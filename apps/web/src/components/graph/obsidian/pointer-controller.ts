export interface GraphPointerHost {
  hitTest: (cssX: number, cssY: number) => number;
  screenToWorld: (x: number, y: number) => { x: number; y: number };
  nodeIdAt: (index: number) => string | null;
  getPan: () => { panX: number; panY: number };
  setPan: (panX: number, panY: number) => void;
  moveNode: (index: number, x: number, y: number) => void;
  releaseNode: (index: number) => void;
  onWheelZoom: (delta: number, offsetCssX: number, offsetCssY: number) => void;
  onContext?: (id: string, cssX: number, cssY: number) => void;
  onActivate?: (id: string) => void;
  onSelectionChanged: (activeIndex: number) => void;
  requestRender: () => void;
}

/** 托管拖拽节点、平移画布、悬停高亮与右键触发的交互状态机。 */
export function attachGraphPointerController(canvas: HTMLCanvasElement, host: GraphPointerHost) {
  let hovered = -1;
  let dragging = -1;
  let panning = false;
  let panStart: { x: number; y: number; panX: number; panY: number } | null = null;
  let movedSinceDown = false;

  const notifySelection = () => host.onSelectionChanged(dragging >= 0 ? dragging : hovered);

  const onContextMenu = (e: MouseEvent) => {
    e.preventDefault();
    const id = host.nodeIdAt(host.hitTest(e.offsetX, e.offsetY));
    if (id && host.onContext) host.onContext(id, e.offsetX, e.offsetY);
  };
  const onWheel = (e: WheelEvent) => {
    e.preventDefault();
    const delta = e.deltaMode === 1 ? e.deltaY * 40 : e.deltaMode === 2 ? e.deltaY * 800 : e.deltaY;
    host.onWheelZoom(delta, e.offsetX, e.offsetY);
  };
  const onPointerDown = (e: PointerEvent) => {
    canvas.setPointerCapture?.(e.pointerId);
    movedSinceDown = false;
    const index = host.hitTest(e.offsetX, e.offsetY);
    const dpr = window.devicePixelRatio || 1;
    if (index >= 0) {
      dragging = index;
      const w = host.screenToWorld(e.offsetX * dpr, e.offsetY * dpr);
      host.moveNode(index, w.x, w.y);
      notifySelection();
    } else {
      panning = true;
      canvas.classList.add('is-grabbing');
      panStart = { x: e.clientX * dpr, y: e.clientY * dpr, ...host.getPan() };
    }
    host.requestRender();
  };
  const onPointerMove = (e: PointerEvent) => {
    const dpr = window.devicePixelRatio || 1;
    if (dragging >= 0) {
      movedSinceDown = true;
      if (host.nodeIdAt(dragging)) {
        const w = host.screenToWorld(e.offsetX * dpr, e.offsetY * dpr);
        host.moveNode(dragging, w.x, w.y);
      }
    } else if (panning && panStart) {
      host.setPan(panStart.panX + e.clientX * dpr - panStart.x, panStart.panY + e.clientY * dpr - panStart.y);
    } else if (e.pointerType === 'mouse') {
      const next = host.hitTest(e.offsetX, e.offsetY);
      if (next !== hovered) {
        hovered = next >= 0 ? next : -1;
        notifySelection();
      }
      canvas.style.cursor = next >= 0 ? 'pointer' : 'grab';
    }
    host.requestRender();
  };
  const onRelease = (e: PointerEvent) => {
    canvas.releasePointerCapture?.(e.pointerId);
    if (dragging >= 0) {
      const id = host.nodeIdAt(dragging);
      if (id) {
        host.releaseNode(dragging);
        if (!movedSinceDown) host.onActivate?.(id);
      }
      dragging = -1;
    }
    panning = false;
    panStart = null;
    canvas.classList.remove('is-grabbing');
    notifySelection();
    host.requestRender();
  };
  const onPointerLeave = () => {
    if (dragging < 0 && !panning && hovered >= 0) {
      hovered = -1;
      notifySelection();
      host.requestRender();
    }
  };

  canvas.addEventListener('contextmenu', onContextMenu);
  canvas.addEventListener('wheel', onWheel, { passive: false });
  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerup', onRelease);
  canvas.addEventListener('pointercancel', onRelease);
  canvas.addEventListener('pointerleave', onPointerLeave);

  return {
    unbind: () => {
      canvas.removeEventListener('contextmenu', onContextMenu);
      canvas.removeEventListener('wheel', onWheel);
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerup', onRelease);
      canvas.removeEventListener('pointercancel', onRelease);
      canvas.removeEventListener('pointerleave', onPointerLeave);
    },
    reset: () => {
      hovered = -1;
      dragging = -1;
      panning = false;
      panStart = null;
      movedSinceDown = false;
      canvas.classList.remove('is-grabbing');
    },
    setHoveredIndex: (index: number) => {
      if (index === hovered) return false;
      hovered = index;
      notifySelection();
      return true;
    },
    activeIndex: () => (dragging >= 0 ? dragging : hovered),
  };
}
