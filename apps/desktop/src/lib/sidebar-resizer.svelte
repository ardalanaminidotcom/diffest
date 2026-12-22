<script lang="ts">
/* eslint-disable @stylistic/key-spacing -- Type annotations follow type-annotation-spacing. */
interface Properties {
  side: "left" | "right";
  controls: string;
  label: string;
  width: number;
  minWidth: number;
  maxWidth: number;
  defaultWidth: number;
  onresize(width: number): void;
}

interface Drag {
  pointerId: number;
  startX: number;
  startWidth: number;
}
/* eslint-enable @stylistic/key-spacing */

const { side, controls, label, width, minWidth, maxWidth, defaultWidth, onresize }: Properties = $props();
const direction = $derived(side === "left" ? 1 : -1);
const keyboardStep = 16;
let drag = $state<Drag | null>(null);

function resize(requested: number): void {
  const next = Math.round(Math.min(maxWidth, Math.max(minWidth, requested)));
  if (next !== width) onresize(next);
}

function startDrag(event: PointerEvent & { currentTarget: HTMLDivElement; }): void {
  if (event.button !== 0 || drag) return;

  event.preventDefault();
  event.currentTarget.setPointerCapture(event.pointerId);
  drag = {
    pointerId : event.pointerId,
    startX    : event.clientX,
    startWidth: width,
  };
}

function move(event: PointerEvent): void {
  if (drag?.pointerId !== event.pointerId) return;
  const delta = (event.clientX - drag.startX) * direction;
  resize(drag.startWidth + delta);
}

function keydown(event: KeyboardEvent): void {
  const step = keyboardStep * direction;
  const next = {
    ArrowLeft : width - step,
    ArrowRight: width + step,
    Home      : minWidth,
    End       : maxWidth,
    Enter     : defaultWidth,
  }[event.key];
  if (typeof next !== "number") return;

  event.preventDefault();
  if (event.key === "Enter") onresize(defaultWidth);
  else resize(next);
}
</script>

<!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions (A window splitter is a focusable separator.) -->
<div class={[
  "relative w-2.5 cursor-col-resize touch-none select-none after:pointer-events-none after:absolute after:inset-y-0 after:start-1/2",
  "after:w-0.5 after:-translate-x-1/2 hover:after:bg-accent focus-visible:after:bg-accent data-resizing:after:bg-accent",
  side === "left"
    ? "z-5 col-start-1 row-[1/-1] translate-x-1/2 justify-self-end"
    : "z-3 col-start-2 row-start-1 -translate-x-1/2 justify-self-start",
]} role="separator" tabindex="0" aria-orientation="vertical" aria-label={label} aria-controls={controls}
  aria-valuenow={width} aria-valuemin={minWidth} aria-valuemax={maxWidth} aria-valuetext={`${ width } pixels`}
  title="Drag to resize. Double-click to reset." data-resizing={drag ? "" : undefined}
  onpointerdown={startDrag} onpointermove={move} onlostpointercapture={() => { drag = null; }}
  ondblclick={() => onresize(defaultWidth)} onkeydown={keydown}></div>
