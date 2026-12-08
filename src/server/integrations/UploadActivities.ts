import { createHash } from 'crypto';
import express, { Express } from 'express';
import { Auth } from '../auth/Auth';

type Transfer = {
    deviceId: string;
    udid: string;
    fileName: string;
    tag: string;
    progress: number;
    lastSent: number;
    expires: number;
    finished: boolean;
    busy: boolean;
};
export type ActivityPayload = { title?: string; message: string; data: Record<string, unknown> };
type Notify = (deviceId: string, payload: ActivityPayload) => Promise<void>;

export class UploadActivities {
    private transfers = new Map<string, Transfer>();
    constructor(private auth: Auth, private mappedDevice: (sub: string) => string | undefined, private notify: Notify) {
        const timer = setInterval(() => this.cleanup(), 60000);
        timer.unref();
    }

    private cleanup(): void {
        const now = Date.now();
        for (const [id, transfer] of this.transfers) {
            if (transfer.expires <= now && !transfer.busy) {
                this.transfers.delete(id);
                if (!transfer.finished) void this.clear(transfer);
            }
        }
    }

    public install(app: Express): void {
        app.post('/api/uploads/live-activity', express.json({ limit: '4kb' }), async (req, res) => {
            const user = this.auth.getRequestUser(req);
            if (!user) {
                res.sendStatus(401);
                return;
            }
            // The global Auth middleware validates Origin before this route.
            const { uploadId, udid, fileName, progress, status } = req.body || {};
            if (
                typeof uploadId !== 'string' ||
                !/^[a-zA-Z0-9_-]{16,64}$/.test(uploadId) ||
                typeof udid !== 'string' ||
                !udid ||
                udid.length > 256 ||
                typeof fileName !== 'string' ||
                !fileName ||
                fileName.length > 255 ||
                typeof progress !== 'number' ||
                !Number.isFinite(progress) ||
                progress < 0 ||
                progress > 100 ||
                !['uploading', 'completed', 'failed'].includes(status)
            ) {
                res.sendStatus(400);
                return;
            }
            if (!this.auth.canRequestUse(req, udid)) {
                res.sendStatus(403);
                return;
            }
            try {
                const result = await this.update(user.sub, { uploadId, udid, fileName, progress, status });
                res.status(result ? 200 : 204).json(result ? { success: true } : undefined);
            } catch {
                res.status(503).json({ error: 'Live Activity unavailable' });
            }
        });
    }

    public async update(
        sub: string,
        input: { uploadId: string; udid: string; fileName: string; progress: number; status: string },
    ): Promise<boolean> {
        const now = Date.now();
        this.cleanup();
        const deviceId = this.mappedDevice(sub);
        if (!deviceId) return false;
        const key = `${sub}/${input.uploadId}`;
        let transfer = this.transfers.get(key);
        if (!transfer) {
            if (this.transfers.size >= 1000) throw Error('Too many transfers');
            transfer = {
                deviceId,
                udid: input.udid,
                fileName: input.fileName,
                tag: `upload_${createHash('sha256').update(key).digest('hex').slice(0, 40)}`,
                progress: 0,
                lastSent: 0,
                expires: now + 30 * 60 * 1000,
                finished: false,
                busy: false,
            };
            this.transfers.set(key, transfer);
        }
        if (transfer.deviceId !== deviceId || transfer.udid !== input.udid || transfer.fileName !== input.fileName)
            throw Error('Transfer identity changed');
        if (transfer.finished || transfer.busy) return true;
        const terminal = input.status !== 'uploading';
        const progress = input.status === 'completed' ? 100 : Math.max(transfer.progress, Math.floor(input.progress));
        transfer.expires = now + 30 * 60 * 1000;
        if (!terminal && transfer.lastSent && (now - transfer.lastSent < 3000 || progress === transfer.progress))
            return true;
        transfer.busy = true;
        try {
            await this.notify(deviceId, {
                title: 'Загрузка файла',
                message: `${transfer.fileName} · ${
                    input.status === 'completed'
                        ? 'Загружен'
                        : input.status === 'failed'
                        ? 'Ошибка загрузки'
                        : `${progress}%`
                }`,
                data: {
                    tag: transfer.tag,
                    live_update: true,
                    progress,
                    progress_max: 100,
                    notification_icon: 'mdi:file-upload',
                    alert_once: true,
                    silent: transfer.lastSent > 0,
                    progress_bar_color:
                        input.status === 'failed' ? '#dc3545' : input.status === 'completed' ? '#22a06b' : '#1688e8',
                },
            });
            transfer.progress = progress;
            transfer.lastSent = now;
            transfer.finished = terminal;
            if (terminal) {
                const completed = transfer;
                const timer = setTimeout(() => void this.clear(completed), 10000);
                timer.unref();
            }
            return true;
        } finally {
            transfer.busy = false;
        }
    }

    private async clear(transfer: Transfer): Promise<void> {
        try {
            await this.notify(transfer.deviceId, { message: 'clear_notification', data: { tag: transfer.tag } });
        } catch {
            /* Upload completion must not depend on push delivery. */
        }
    }
}
