import WebSocket from 'ws';
import { UploadActivities, ActivityPayload } from './UploadActivities';
import express, { Express } from 'express';
import * as fs from 'fs';
import * as path from 'path';
import { HomeAssistantConfiguration } from '../../types/Configuration';
import { Auth } from '../auth/Auth';

type Device = { udid: string; name: string; type: string; state: string; entityIds: string[] };
type RegistryDevice = { id: string; name_by_user?: string; name?: string };
type RegistryEntity = { entity_id: string; device_id?: string | null };
type Mappings = Record<string, string[]>;

export class HomeAssistant {
    constructor(private config: HomeAssistantConfiguration, private auth: Auth) {}

    public async devices(): Promise<Device[]> {
        if (!this.config.enabled || !this.config.url || !this.config.token) throw Error('Integration disabled');
        const url = new URL(this.config.url);
        if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash)
            throw Error('Invalid Home Assistant URL');
        url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
        url.pathname = `${url.pathname.replace(/\/$/, '')}/api/websocket`;
        return new Promise((resolve, reject) => {
            const ws = new WebSocket(url.toString(), {
                handshakeTimeout: 10000,
                rejectUnauthorized: true,
                maxPayload: 8 * 1024 * 1024,
            });
            let settled = false;
            let registryDevices: RegistryDevice[] | undefined;
            let notifyEntities: RegistryEntity[] | undefined;
            const finish = (devices?: Device[]): void => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                if (devices) resolve(devices);
                else reject(Error('Home Assistant unavailable'));
                ws.terminate();
            };
            const timer = setTimeout(() => finish(), 10000);
            ws.on('error', () => finish());
            ws.on('close', () => finish());
            ws.on('message', (data) => {
                try {
                    const message = JSON.parse(data.toString());
                    if (message.type === 'auth_required')
                        ws.send(JSON.stringify({ type: 'auth', access_token: this.config.token }));
                    else if (message.type === 'auth_invalid') finish();
                    else if (message.type === 'auth_ok') {
                        ws.send(JSON.stringify({ id: 1, type: 'config/device_registry/list' }));
                        ws.send(JSON.stringify({ id: 2, type: 'config/entity_registry/list' }));
                    } else if (message.type === 'result' && [1, 2].includes(message.id)) {
                        if (!message.success || !Array.isArray(message.result)) return finish();
                        if (message.id === 1) registryDevices = message.result;
                        else {
                            notifyEntities = (message.result as RegistryEntity[]).filter(
                                (entity) =>
                                    typeof entity.entity_id === 'string' &&
                                    entity.entity_id.startsWith('notify.') &&
                                    typeof entity.device_id === 'string',
                            );
                        }
                        if (registryDevices && notifyEntities) {
                            const entitiesByDevice = new Map<string, string[]>();
                            for (const entity of notifyEntities) {
                                const ids = entitiesByDevice.get(entity.device_id!) || [];
                                ids.push(entity.entity_id);
                                entitiesByDevice.set(entity.device_id!, ids);
                            }
                            finish(
                                registryDevices
                                    .filter((device) => entitiesByDevice.has(device.id))
                                    .map((device) => {
                                        if (typeof device.id !== 'string' || !device.id) throw Error('Invalid device');
                                        return {
                                            udid: device.id,
                                            entityIds: entitiesByDevice.get(device.id)!.sort(),
                                            name: device.name_by_user || device.name || device.id,
                                            type: 'home-assistant',
                                            state: '',
                                        };
                                    }),
                            );
                        }
                    }
                } catch {
                    finish();
                }
            });
        });
    }

    private read(): Mappings {
        const file = this.config.mappingsFile || './data/home-assistant-mappings.json';
        const mappings = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
        this.validate(mappings);
        return mappings;
    }

    private validate(value: unknown): asserts value is Mappings {
        if (
            !value ||
            typeof value !== 'object' ||
            Array.isArray(value) ||
            !Object.values(value).every(
                (ids) => Array.isArray(ids) && ids.every((id) => typeof id === 'string' && id.length > 0),
            )
        )
            throw Error('Invalid mappings');
    }

    private validateOneToOne(mappings: Mappings): void {
        const assigned = new Set<string>();
        for (const ids of Object.values(mappings)) {
            if (ids.length > 1) throw Error('Only one device per user');
            for (const id of ids) {
                if (assigned.has(id)) throw Error('Device already assigned');
                assigned.add(id);
            }
        }
    }

    private async notifyUpload(deviceId: string, payload: ActivityPayload): Promise<void> {
        if (!this.config.enabled || !this.config.url || !this.config.token) throw Error('Integration disabled');
        const url = new URL(this.config.url);
        if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash)
            throw Error('Invalid Home Assistant URL');
        url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
        url.pathname = `${url.pathname.replace(/\/$/, '')}/api/websocket`;
        await new Promise<void>((resolve, reject) => {
            const ws = new WebSocket(url.toString(), {
                handshakeTimeout: 10000,
                rejectUnauthorized: true,
                maxPayload: 1024 * 1024,
            });
            let settled = false;
            const finish = (ok = false): void => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                ws.terminate();
                if (ok) resolve();
                else reject(Error('Home Assistant notification failed'));
            };
            const timer = setTimeout(() => finish(), 15000);
            ws.on('error', () => finish());
            ws.on('close', () => finish());
            ws.on('message', (raw) => {
                try {
                    const message = JSON.parse(raw.toString());
                    if (message.type === 'auth_required')
                        ws.send(JSON.stringify({ type: 'auth', access_token: this.config.token }));
                    else if (message.type === 'auth_invalid') finish();
                    else if (message.type === 'auth_ok')
                        ws.send(
                            JSON.stringify({
                                id: 1,
                                type: 'execute_script',
                                variables: { upload_message: payload.message },
                                sequence: [
                                    {
                                        device_id: deviceId,
                                        domain: 'mobile_app',
                                        type: 'notify',
                                        ...(payload.title ? { title: payload.title } : {}),
                                        message: '{{ upload_message }}',
                                        data: payload.data,
                                    },
                                ],
                            }),
                        );
                    else if (message.type === 'result' && message.id === 1) finish(message.success === true);
                } catch {
                    finish();
                }
            });
        });
    }

    public install(app: Express): void {
        new UploadActivities(
            this.auth,
            (sub) => {
                if (!this.config.enabled) return undefined;
                const mappings = this.read();
                return Object.prototype.hasOwnProperty.call(mappings, sub) && mappings[sub].length === 1
                    ? mappings[sub][0]
                    : undefined;
            },
            (deviceId, payload) => this.notifyUpload(deviceId, payload),
        ).install(app);
        app.use('/api/home-assistant', (req, res, next) => {
            res.setHeader('Cache-Control', 'no-store');
            if (!this.auth.isRequestAdmin(req)) {
                res.sendStatus(403);
                return;
            }
            if (!this.config.enabled) {
                res.sendStatus(404);
                return;
            }
            // Auth also checks the configured public origin for authenticated mutations.
            if (req.method !== 'GET' && req.headers['sec-fetch-site'] === 'cross-site') {
                res.sendStatus(403);
                return;
            }
            next();
        });
        app.get('/api/home-assistant/status', async (_req, res) => {
            try {
                await this.devices();
                res.json({ connected: true });
            } catch {
                res.json({ connected: false });
            }
        });
        app.get('/api/home-assistant/devices', async (_req, res) => {
            try {
                res.json({ devices: await this.devices() });
            } catch {
                res.status(503).json({ error: 'Home Assistant unavailable' });
            }
        });
        app.get('/api/home-assistant/mappings', (_req, res) => {
            try {
                res.json({
                    grants: this.read(),
                    users: this.auth.getKnownUsers(),
                    profiles: this.auth.getKnownProfiles(),
                });
            } catch {
                res.status(500).json({ error: 'Unable to read mappings' });
            }
        });
        app.put('/api/home-assistant/mappings', express.json({ limit: '128kb' }), (req, res) => {
            try {
                this.validate(req.body.grants);
                this.validateOneToOne(req.body.grants);
                const file = path.resolve(this.config.mappingsFile || './data/home-assistant-mappings.json');
                fs.mkdirSync(path.dirname(file), { recursive: true });
                fs.writeFileSync(`${file}.tmp`, JSON.stringify(req.body.grants, null, 2), { mode: 0o600 });
                fs.renameSync(`${file}.tmp`, file);
                res.json({ success: true });
            } catch {
                res.status(400).json({ error: 'Unable to save mappings' });
            }
        });
    }
}
