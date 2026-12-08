type Bounds = { left: number; top: number; right: number; bottom: number };
type Point = { x: number; y: number };
type Dock = { edge: 'left' | 'right' | 'top' | 'bottom'; fraction: number };
const clamp = (value: number, min: number, max: number): number => Math.max(min, Math.min(max, value));

export function dockToolbar(point: Point, bounds: Bounds): Dock {
    const edges: [Dock['edge'], number][] = [
        ['left', Math.abs(point.x - bounds.left)],
        ['right', Math.abs(bounds.right - point.x)],
        ['top', Math.abs(point.y - bounds.top)],
        ['bottom', Math.abs(bounds.bottom - point.y)],
    ];
    edges.sort((a, b) => a[1] - b[1]);
    const edge = edges[0][0];
    const vertical = edge === 'left' || edge === 'right';
    const min = vertical ? bounds.top : bounds.left;
    const max = vertical ? bounds.bottom : bounds.right;
    return { edge, fraction: max > min ? clamp(((vertical ? point.y : point.x) - min) / (max - min), 0, 1) : 0 };
}

export class FloatingToolbarDrag {
    private dock?: Dock;
    private drag?: { id: number; x: number; y: number; origin: Point; point: Point; moved: boolean; bounds: Bounds };
    private suppressClick = false;
    private observer?: ResizeObserver;
    constructor(private holder: HTMLElement, private handle: HTMLElement) {
        handle.addEventListener('pointerdown', this.onDown);
        handle.addEventListener('pointermove', this.onMove);
        handle.addEventListener('pointerup', this.onUp);
        handle.addEventListener('pointercancel', this.onUp);
        handle.addEventListener('lostpointercapture', this.onUp);
        handle.addEventListener('click', this.onClick, true);
        holder.addEventListener('change', this.onLayout);
        window.addEventListener('resize', this.onLayout);
        if (typeof ResizeObserver !== 'undefined' && holder.parentElement) {
            this.observer = new ResizeObserver(this.onLayout);
            this.observer.observe(holder.parentElement);
        }
    }
    private bounds(): Bounds | undefined {
        const parent = this.holder.offsetParent as HTMLElement | null;
        if (!parent) return;
        const probe = document.createElement('div');
        probe.style.cssText =
            'position:absolute;visibility:hidden;pointer-events:none;top:var(--toolbar-inset-top,28px);right:var(--toolbar-inset-right,28px);bottom:var(--toolbar-inset-bottom,28px);left:var(--toolbar-inset-left,28px)';
        parent.appendChild(probe);
        const box = probe.getBoundingClientRect();
        const origin = parent.getBoundingClientRect();
        probe.remove();
        const left = Math.min(
            Math.max(0, box.left - origin.left),
            Math.max(0, parent.clientWidth - this.holder.offsetWidth),
        );
        const top = Math.min(
            Math.max(0, box.top - origin.top),
            Math.max(0, parent.clientHeight - this.holder.offsetHeight),
        );
        return {
            left,
            top,
            right: Math.max(left, box.right - origin.left - this.holder.offsetWidth),
            bottom: Math.max(top, box.bottom - origin.top - this.holder.offsetHeight),
        };
    }
    private place(point: Point): void {
        this.holder.classList.add('has-drag-position');
        this.holder.style.left = `${point.x}px`;
        this.holder.style.top = `${point.y}px`;
        this.holder.style.right = this.holder.style.bottom = 'auto';
        this.holder.style.transform = 'none';
    }
    private reset(): void {
        for (const key of ['left', 'top', 'right', 'bottom', 'transform']) this.holder.style.removeProperty(key);
        this.holder.classList.remove('has-drag-position');
    }
    private onLayout = (): void => {
        if (this.drag) return;
        if (!this.holder.classList.contains('is-collapsed')) {
            this.reset();
            return;
        }
        const bounds = this.bounds();
        if (!bounds || !this.dock) return;
        const { edge, fraction } = this.dock;
        this.place({
            x:
                edge === 'left'
                    ? bounds.left
                    : edge === 'right'
                    ? bounds.right
                    : bounds.left + (bounds.right - bounds.left) * fraction,
            y:
                edge === 'top'
                    ? bounds.top
                    : edge === 'bottom'
                    ? bounds.bottom
                    : bounds.top + (bounds.bottom - bounds.top) * fraction,
        });
    };
    private onDown = (event: PointerEvent): void => {
        this.suppressClick = false;
        if (!event.isPrimary || event.button !== 0 || !this.holder.classList.contains('is-collapsed')) return;
        const bounds = this.bounds();
        const parent = this.holder.offsetParent as HTMLElement | null;
        if (!bounds || !parent) return;
        event.stopPropagation();
        const rect = this.holder.getBoundingClientRect();
        const origin = parent.getBoundingClientRect();
        const point = { x: rect.left - origin.left, y: rect.top - origin.top };
        this.drag = {
            id: event.pointerId,
            x: event.clientX,
            y: event.clientY,
            origin: point,
            point,
            moved: false,
            bounds,
        };
        this.handle.setPointerCapture(event.pointerId);
    };
    private onMove = (event: PointerEvent): void => {
        const drag = this.drag;
        if (!drag || event.pointerId !== drag.id) return;
        const dx = event.clientX - drag.x,
            dy = event.clientY - drag.y;
        if (!drag.moved && Math.hypot(dx, dy) < 6) return;
        drag.moved = true;
        event.preventDefault();
        event.stopPropagation();
        this.holder.classList.add('is-dragging');
        drag.point = {
            x: clamp(drag.origin.x + dx, drag.bounds.left, drag.bounds.right),
            y: clamp(drag.origin.y + dy, drag.bounds.top, drag.bounds.bottom),
        };
        this.place(drag.point);
    };
    private onUp = (event: PointerEvent): void => {
        const drag = this.drag;
        if (!drag || event.pointerId !== drag.id) return;
        this.drag = undefined;
        this.holder.classList.remove('is-dragging');
        if (drag.moved) {
            event.preventDefault();
            event.stopPropagation();
            this.suppressClick = true;
            this.dock = dockToolbar(drag.point, drag.bounds);
            this.onLayout();
        }
        if (this.handle.hasPointerCapture(event.pointerId)) this.handle.releasePointerCapture(event.pointerId);
    };
    private onClick = (event: MouseEvent): void => {
        if (!this.suppressClick || event.detail === 0) return;
        this.suppressClick = false;
        event.preventDefault();
        event.stopImmediatePropagation();
    };
    public dispose(): void {
        this.observer?.disconnect();
        window.removeEventListener('resize', this.onLayout);
        this.holder.removeEventListener('change', this.onLayout);
        this.handle.removeEventListener('pointerdown', this.onDown);
        this.handle.removeEventListener('pointermove', this.onMove);
        this.handle.removeEventListener('pointerup', this.onUp);
        this.handle.removeEventListener('pointercancel', this.onUp);
        this.handle.removeEventListener('lostpointercapture', this.onUp);
        this.handle.removeEventListener('click', this.onClick, true);
    }
}
