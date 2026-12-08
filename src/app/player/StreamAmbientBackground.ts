import type { BasePlayer } from './BasePlayer';

/** Samples a tiny copy of the frame; decoding and the full-size canvas stay untouched. */
export class StreamAmbientBackground {
    private readonly canvas = document.createElement('canvas');
    private readonly background = document.createElement('div');
    private readonly context: CanvasRenderingContext2D | null;
    private readonly timer: number;
    private lastSample = -Infinity;
    private disposed = false;
    private unreadable = false;

    constructor(private video: HTMLElement, private view: HTMLElement, private player: BasePlayer) {
        this.canvas.width = this.canvas.height = 16;
        this.context = this.canvas.getContext('2d', { willReadFrequently: true });
        this.background.className = 'stream-ambient';
        this.background.setAttribute('aria-hidden', 'true');
        view.prepend(this.background);
        // Read WebGL canvases in the same task as presentation, before their buffer is cleared.
        player.on('video-presented', this.sample);
        // Video-backed players also work when they do not emit presentation events.
        this.timer = window.setInterval(this.sample, 1000);
    }

    private sample = (): void => {
        if (this.disposed || this.unreadable || document.hidden || !this.context) return;
        if (!this.view.isConnected) {
            this.dispose();
            return;
        }
        const now = performance.now();
        if (now - this.lastSample < 800) return;
        const source = this.video.querySelector<HTMLCanvasElement | HTMLVideoElement | HTMLImageElement>(
            '.video-layer',
        );
        if (!source) return;
        if (source.tagName === 'VIDEO' && (source as HTMLVideoElement).readyState < 2) return;
        if (source.tagName === 'IMG' && !(source as HTMLImageElement).naturalWidth) return;
        if (!source.width || !source.height) {
            if (source.tagName === 'CANVAS') return;
        }
        this.lastSample = now;
        try {
            this.context.clearRect(0, 0, 16, 16);
            this.context.drawImage(source, 0, 0, 16, 16);
            const { data } = this.context.getImageData(0, 0, 16, 16);
            let red = 0,
                green = 0,
                blue = 0,
                weight = 0;
            for (let i = 0; i < data.length; i += 4) {
                const alpha = data[i + 3] / 255;
                red += data[i] * alpha;
                green += data[i + 1] * alpha;
                blue += data[i + 2] * alpha;
                weight += alpha;
            }
            // A cleared WebGL buffer must not overwrite the last valid frame color.
            if (!weight) return;
            const color = [red, green, blue].map((channel) => Math.round((channel / weight) * 0.55));
            this.background.style.backgroundColor = `rgb(${color.join(', ')})`;
        } catch (error) {
            // Cross-origin MJPEG can be displayed but cannot be sampled without CORS.
            if (error instanceof Error && error.name === 'SecurityError') this.unreadable = true;
        }
    };

    public dispose(): void {
        if (this.disposed) return;
        this.disposed = true;
        window.clearInterval(this.timer);
        this.player.off('video-presented', this.sample);
        this.background.remove();
    }
}
