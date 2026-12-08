import { EventEmitter } from 'events';
import { randomBytes, createHash } from 'crypto';
import * as http from 'http';
import * as https from 'https';
import * as fs from 'fs';
import * as path from 'path';
import express, { Express, Request, Response } from 'express';
import { Config } from '../Config';
import { KeycloakConfiguration } from '../../types/Configuration';

type UserProfile = { name: string; admin?: boolean; picture?: string; email?: string };

type Identity = { sub: string; name: string; admin: boolean; expires: number; picture?: string; email?: string };
type Session = Identity & { sockets: Set<{ close(code?: number, reason?: string): void }> };
const random = () => randomBytes(32).toString('hex');

export class Auth extends EventEmitter {
    private static instance: Auth;
    public static getInstance(): Auth {
        if (!this.instance) this.instance = new Auth(Config.getInstance().auth);
        return this.instance;
    }
    private deviceProviders = new Map<string, () => { udid: string; name: string; state: string }[]>();
    public registerDeviceProvider(type: string, provider: () => { udid: string; name: string; state: string }[]): void {
        this.deviceProviders.set(type, provider);
    }
    private sessions = new Map<string, Session>();
    private pending = new Map<string, { verifier: string; expires: number }>();
    private contexts = new WeakMap<object, Session>();
    private grants: Record<string, string[]> = Object.create(null);
    private profiles: Record<string, UserProfile> = Object.create(null);
    private users: Record<string, string> = Object.create(null);
    public readonly enabled: boolean;
    constructor(private config: KeycloakConfiguration) {
        super();
        this.enabled = config.enabled === true;
        if (!this.enabled) return;
        for (const key of ['issuer', 'clientId', 'clientSecret', 'publicUrl', 'permissionsFile'] as const) {
            if (!config[key]) throw Error(`auth.${key} is required`);
        }
        for (const value of [config.issuer, config.publicUrl]) {
            const url = new URL(value!);
            if (
                url.protocol !== 'https:' &&
                !(url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname))
            ) {
                throw Error('Keycloak authentication requires HTTPS (HTTP allowed on localhost)');
            }
        }
        if (fs.existsSync(config.permissionsFile!)) {
            const saved = JSON.parse(fs.readFileSync(config.permissionsFile!, 'utf8'));
            this.validateGrants(saved.grants);
            this.grants = saved.grants;
            this.users = saved.users || Object.create(null);
            this.profiles = saved.profiles || Object.create(null);
        }
        const timer = setInterval(() => {
            for (const [id, session] of this.sessions) if (session.expires <= Date.now()) this.removeSession(id);
            for (const [id, state] of this.pending) if (state.expires <= Date.now()) this.pending.delete(id);
        }, 1000);
        timer.unref();
    }
    public getRequestUser(req: http.IncomingMessage): { sub: string } | undefined {
        const session = this.session(req);
        return this.enabled && session ? { sub: session.sub } : undefined;
    }
    public canRequestUse(req: http.IncomingMessage, udid: string): boolean {
        return this.enabled && this.allowed(this.session(req), udid);
    }
    public isRequestAdmin(req: http.IncomingMessage): boolean {
        return this.enabled && this.session(req)?.admin === true;
    }
    public getKnownUsers(): Record<string, string> {
        return { ...this.users };
    }
    public getKnownProfiles(): Record<string, UserProfile> {
        const profiles: Record<string, UserProfile> = { ...this.profiles };
        for (const session of this.sessions.values()) {
            if (session.expires <= Date.now()) continue;
            profiles[session.sub] = {
                name: session.name || this.users[session.sub] || session.sub,
                admin: session.admin,
                picture: session.picture,
                email: session.email,
            };
        }
        return profiles;
    }
    private persist(grants = this.grants): void {
        const file = this.config.permissionsFile!;
        fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
        fs.writeFileSync(
            `${file}.tmp`,
            JSON.stringify({ grants, users: this.users, profiles: this.getKnownProfiles() }, null, 2),
            { mode: 0o600 },
        );
        fs.renameSync(`${file}.tmp`, file);
    }
    private endpoint(name: string): string {
        return `${this.config.issuer!.replace(/\/$/, '')}/protocol/openid-connect/${name}`;
    }
    private callback(): string {
        return `${this.config.publicUrl!.replace(/\/$/, '')}/auth/callback`;
    }
    private cookie(req: http.IncomingMessage, name: string): string {
        return (
            (req.headers.cookie || '')
                .split(';')
                .map((v) => v.trim())
                .find((v) => v.startsWith(`${name}=`))
                ?.slice(name.length + 1) || ''
        );
    }
    private setCookie(res: Response, name: string, value: string, maxAge: number): void {
        res.cookie(name, value, {
            httpOnly: true,
            sameSite: 'lax',
            secure: this.config.publicUrl!.startsWith('https:'),
            path: '/',
            maxAge,
        });
    }
    private session(req: http.IncomingMessage): Session | undefined {
        const session = this.sessions.get(this.cookie(req, 'scrcpy_session'));
        return session && session.expires > Date.now() ? session : undefined;
    }
    private removeSession(id: string): void {
        const session = this.sessions.get(id);
        this.sessions.delete(id);
        session?.sockets.forEach((ws) => ws.close(1008, 'Session ended'));
    }
    private async post(endpoint: string, values: Record<string, string>): Promise<any> {
        const body = new URLSearchParams({
            ...values,
            client_id: this.config.clientId!,
            client_secret: this.config.clientSecret!,
        }).toString();
        return new Promise((resolve, reject) => {
            const url = new URL(this.endpoint(endpoint));
            const request = (url.protocol === 'https:' ? https : http).request(
                url,
                {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/x-www-form-urlencoded',
                        'Content-Length': Buffer.byteLength(body),
                    },
                },
                (response) => {
                    let data = '';
                    response.on('data', (chunk) => {
                        data += chunk;
                        if (data.length > 1024 * 1024) request.destroy(Error('Response too large'));
                    });
                    response.on('end', () => {
                        try {
                            if (response.statusCode !== 200) {
                                throw Error(`Keycloak ${endpoint}: HTTP ${response.statusCode}`);
                            }
                            let parsed: unknown;
                            try {
                                parsed = JSON.parse(data);
                            } catch {
                                throw Error(`Keycloak ${endpoint}: invalid JSON response`);
                            }
                            resolve(parsed);
                        } catch (error) {
                            reject(error);
                        }
                    });
                    response.on('error', reject);
                },
            );
            request.setTimeout(10000, () => request.destroy(Error('Keycloak timeout')));
            request.on('error', reject);
            request.end(body);
        });
    }
    public install(app: Express): void {
        app.get('/auth/me', (req, res) => {
            res.setHeader('Cache-Control', 'no-store');
            const session = this.session(req);
            res.json({
                enabled: this.enabled,
                user: session
                    ? {
                          sub: session.sub,
                          name: session.name,
                          admin: session.admin,
                          picture: session.picture,
                          email: session.email,
                      }
                    : null,
            });
        });
        if (!this.enabled) return;
        app.use('/auth', (_req, res, next) => {
            res.setHeader('Cache-Control', 'no-store');
            next();
        });
        app.get('/auth/login', (_req, res) => {
            const state = random();
            const verifier = random();
            this.pending.set(state, { verifier, expires: Date.now() + 300000 });
            this.setCookie(res, 'scrcpy_state', state, 300000);
            const url = new URL(this.endpoint('auth'));
            url.search = new URLSearchParams({
                client_id: this.config.clientId!,
                redirect_uri: this.callback(),
                response_type: 'code',
                scope: 'openid profile email',
                state,
                code_challenge: createHash('sha256')
                    .update(verifier)
                    .digest('base64')
                    .replace(/=/g, '')
                    .replace(/\+/g, '-')
                    .replace(/\//g, '_'),
                code_challenge_method: 'S256',
            }).toString();
            res.redirect(url.toString());
        });
        app.get('/auth/callback', (req, res) => {
            const state = typeof req.query.state === 'string' ? req.query.state : '';
            const pending = this.pending.get(state);
            this.pending.delete(state);
            if (
                !pending ||
                pending.expires <= Date.now() ||
                state !== this.cookie(req, 'scrcpy_state') ||
                typeof req.query.code !== 'string'
            ) {
                res.status(400).send('Invalid login state');
                return;
            }
            this.setCookie(res, 'scrcpy_state', '', 0);
            this.login(req.query.code, pending.verifier, req, res).catch((error: Error & { code?: string }) => {
                // Never log authorization codes, tokens, client secrets or raw Keycloak responses.
                console.error('[Auth] Login failed:', error.code || error.message);
                res.status(403).send('Login failed or required role missing');
            });
        });
        app.use((req, res, next) => {
            const session = this.session(req);
            if (!session) {
                if (req.method === 'GET' && req.accepts('html')) res.redirect('/auth/login');
                else res.status(401).json({ error: 'Authentication required' });
                return;
            }
            if (req.method !== 'GET' && req.headers.origin !== new URL(this.config.publicUrl!).origin) {
                res.status(403).json({ error: 'Invalid origin' });
                return;
            }
            next();
        });
        app.post('/auth/logout', (_req, res) => {
            this.removeSession(this.cookie(_req, 'scrcpy_session'));
            this.setCookie(res, 'scrcpy_session', '', 0);
            res.json({ success: true });
        });
        app.get('/auth/admin', (req, res) => {
            if (!this.session(req)?.admin) {
                res.sendStatus(403);
                return;
            }
            res.redirect('/?access=devices');
        });
        app.get('/auth/devices', (req, res) => {
            if (!this.session(req)?.admin) {
                res.sendStatus(403);
                return;
            }
            try {
                const devices = Array.from(this.deviceProviders.entries()).reduce<
                    { udid: string; name: string; state: string; type: string }[]
                >((list, [type, provider]) => list.concat(provider().map((device) => ({ ...device, type }))), []);
                res.json({ devices });
            } catch {
                res.status(503).json({ error: 'Unable to load devices' });
            }
        });
        app.get('/auth/permissions', (req, res) => {
            if (!this.session(req)?.admin) {
                res.sendStatus(403);
                return;
            }
            res.json({ grants: this.grants, users: this.users, profiles: this.getKnownProfiles() });
        });
        app.put('/auth/permissions', express.json({ limit: '128kb' }), (req, res) => {
            if (!this.session(req)?.admin) {
                res.sendStatus(403);
                return;
            }
            try {
                this.validateGrants(req.body.grants);
                this.persist(req.body.grants);
                this.grants = req.body.grants;
                this.emit('permissionsChanged');
                for (const session of this.sessions.values())
                    if (!session.admin)
                        session.sockets.forEach((ws) => ws.close(1008, 'Device permissions changed; reload'));
                res.json({ success: true });
            } catch {
                res.status(400).json({ error: 'Unable to save permissions: expected subject → device ID array' });
            }
        });
        app.use('/mjpeg/:udid', (req, res, next) => {
            if (!this.allowed(this.session(req), req.params.udid)) {
                res.sendStatus(403);
                return;
            }
            next();
        });
    }
    private async login(code: string, verifier: string, req: Request, res: Response): Promise<void> {
        const token = await this.post('token', {
            grant_type: 'authorization_code',
            code,
            code_verifier: verifier,
            redirect_uri: this.callback(),
        });
        const claims = await this.post('token/introspect', { token: token.access_token });
        const roles = claims.resource_access?.[this.config.clientId!]?.roles || [];
        const admin = roles.includes(this.config.adminRole || 'admin');
        if (!claims.active) throw Error('Invalid token: inactive');
        if (typeof claims.sub !== 'string' || !claims.sub) throw Error('Invalid token: missing subject');
        if (claims.iss !== this.config.issuer!.replace(/\/$/, '')) throw Error('Invalid token: issuer mismatch');
        if (claims.client_id !== this.config.clientId) throw Error('Invalid token: client ID mismatch');
        if (!Number.isFinite(claims.exp) || claims.exp * 1000 <= Date.now())
            throw Error('Invalid token: expired or missing expiry');
        if (!admin && !roles.includes(this.config.userRole || 'user')) {
            throw Error(
                'Invalid token: required client role missing in introspection (check role assignments and mapper)',
            );
        }
        this.removeSession(this.cookie(req, 'scrcpy_session'));
        const id = random();
        this.sessions.set(id, {
            sub: claims.sub,
            name: claims.name || claims.preferred_username || claims.sub,
            picture: typeof claims.picture === 'string' ? claims.picture : undefined,
            email: typeof claims.email === 'string' ? claims.email : undefined,
            admin,
            expires: claims.exp * 1000,
            sockets: new Set(),
        });
        this.users[claims.sub] = claims.name || claims.preferred_username || claims.sub;
        this.profiles[claims.sub] = {
            name: this.users[claims.sub],
            admin,
            picture: typeof claims.picture === 'string' ? claims.picture : undefined,
            email: typeof claims.email === 'string' ? claims.email : undefined,
        };
        this.persist();
        this.emit('permissionsChanged');
        this.setCookie(res, 'scrcpy_session', id, claims.exp * 1000 - Date.now());
        res.redirect('/');
    }
    private validateGrants(grants: unknown): void {
        if (
            !grants ||
            typeof grants !== 'object' ||
            Array.isArray(grants) ||
            !Object.values(grants).every(
                (v) => Array.isArray(v) && v.every((id) => typeof id === 'string' && id.length > 0),
            )
        )
            throw Error('Invalid permissions');
    }
    private allowed(session: Identity | undefined, udid: string): boolean {
        return (
            !this.enabled ||
            !!(
                session &&
                session.expires > Date.now() &&
                (session.admin ||
                    (udid &&
                        Object.prototype.hasOwnProperty.call(this.grants, session.sub) &&
                        this.grants[session.sub].includes(udid)))
            )
        );
    }
    public getDeviceUsers(socket: object, udid: string): { sub: string; name: string; picture?: string }[] {
        if (!this.enabled || !this.canUse(socket, udid)) return [];
        const ids = new Set([...Object.keys(this.users), ...Object.keys(this.profiles), ...Object.keys(this.grants)]);
        return Array.from(ids)
            .filter((id) => this.profiles[id]?.admin || this.grants[id]?.includes(udid))
            .map((id) => ({
                sub: id,
                name: this.profiles[id]?.name || this.users[id] || id,
                picture: this.profiles[id]?.picture,
            }))
            .sort((a, b) => a.name.localeCompare(b.name));
    }
    public canUse(socket: object, udid: string): boolean {
        return this.allowed(this.contexts.get(socket), udid);
    }
    public isAdmin(socket: object): boolean {
        const session = this.contexts.get(socket);
        return !this.enabled || !!(session?.admin && session.expires > Date.now());
    }
    public inherit(parent: object, child: object): void {
        const session = this.contexts.get(parent);
        if (session) this.contexts.set(child, session);
    }
    public attach(
        ws: { close(code?: number, reason?: string): void; once(event: string, callback: () => void): unknown },
        req: http.IncomingMessage,
    ): boolean {
        if (!this.enabled) return true;
        const session = this.session(req);
        if (!session || req.headers.origin !== new URL(this.config.publicUrl!).origin) return false;
        this.contexts.set(ws, session);
        session.sockets.add(ws);
        ws.once('close', () => session.sockets.delete(ws));
        return true;
    }
    public allowRequest(socket: object, url: URL): boolean {
        if (!this.enabled) return true;
        const action = url.searchParams.get('action');
        if (action === 'multiplex' || action === 'goog-device-list' || action === 'appl-device-list') return true;
        if (action === 'proxy-ws') return this.isAdmin(socket);
        if (action === 'stream-webrtc') return this.canUse(socket, url.searchParams.get('udid') || '');
        if (url.pathname.startsWith('/proxy-adb/')) {
            try {
                return this.canUse(socket, decodeURIComponent(url.pathname.split('/')[2]));
            } catch {
                return false;
            }
        }
        if (action === 'proxy-adb' || action === 'devtools')
            return this.canUse(socket, url.searchParams.get('udid') || '');
        return this.isAdmin(socket);
    }
    public allowChannel(socket: object, code: string, data?: ArrayBuffer): boolean {
        if (!this.enabled) return true;
        if (['HSTS', 'GTRC', 'ATRC', 'SHEL'].includes(code)) return true;
        if (!['FSLS', 'WDAP', 'QVHS'].includes(code) || !data || data.byteLength < 4) return false;
        const buffer = Buffer.from(data);
        const length = buffer.readInt32LE(0);
        return (
            length > 0 &&
            length <= buffer.length - 4 &&
            this.canUse(socket, buffer.slice(4, 4 + length).toString('utf8'))
        );
    }
}
