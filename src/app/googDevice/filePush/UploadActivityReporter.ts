/** Best-effort push updates; never delays or interrupts the file transfer. */
export class UploadActivityReporter {
    private readonly uploadId = Array.from(crypto.getRandomValues(new Uint8Array(16)))
        .map((value) => value.toString(16).padStart(2, '0'))
        .join('');
    private queue = Promise.resolve();
    private lastSent = 0;
    private finished = false;
    private disabled = false;
    private warned = false;
    constructor(private udid: string, private fileName: string) {
        this.update(0, false, false);
    }
    public update(progress: number, finished: boolean, error: boolean): void {
        if (this.finished || this.disabled) return;
        const terminal = finished || error;
        const now = Date.now();
        if (!terminal && this.lastSent && now - this.lastSent < 3000) return;
        this.lastSent = now;
        this.finished = terminal;
        const body = JSON.stringify({
            uploadId: this.uploadId,
            udid: this.udid,
            fileName: this.fileName,
            progress: error ? 0 : Math.max(0, Math.min(100, progress)),
            status: error ? 'failed' : finished ? 'completed' : 'uploading',
        });
        this.queue = this.queue
            .then(async () => {
                if (this.disabled) return;
                const abort = new AbortController();
                const timeout = window.setTimeout(() => abort.abort(), 20000);
                try {
                    const response = await fetch('/api/uploads/live-activity', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body,
                        signal: abort.signal,
                        keepalive: terminal,
                    });
                    if ([204, 401, 403, 404].includes(response.status)) this.disabled = true;
                    else if (!response.ok) throw Error('Live Activity update failed');
                } finally {
                    window.clearTimeout(timeout);
                }
            })
            .catch(() => {
                if (!this.warned) {
                    this.warned = true;
                    console.warn('[Home Assistant] Live Activity unavailable; the file upload continues.');
                }
            });
    }
}
