const previewDelay = 380;
const leaveDelay = 240;

class Sidebar {

  public readonly projects: boolean;

  public readonly id: string;

  public readonly label: string;

  public button: HTMLButtonElement | undefined = $state();

  public collapsed = $state(false);

  public compact = $state(false);

  public docked = $derived(!this.collapsed && !this.compact);

  public floating = $state(false);

  public visible = $derived(this.docked || this.floating);

  #timer: ReturnType<typeof globalThis.setTimeout> | undefined;

  #preview = false;

  public constructor(id: "projects" | "changed-files") {
    this.id = id;
    this.projects = id === "projects";
    this.label = this.projects ? "Projects" : "Files";
  }

  public get action(): string {
    if (this.floating && !this.compact) return `Pin ${ this.label } sidebar`;
    return `${ this.visible ? "Collapse" : "Open" } ${ this.label } sidebar`;
  }

  public toggle(): void {
    const open = this.floating;
    this.dismiss();
    if (this.compact) this.floating = !open;
    else this.collapsed = !this.collapsed;
    this.button?.focus({ preventScroll: true });
  }

  public enter(event: PointerEvent): void {
    this.cancel();
    if (event.pointerType !== "mouse" || this.visible || this.button?.disabled) return;

    this.#timer = globalThis.setTimeout(() => {
      this.floating = true;
      this.#preview = true;
    }, previewDelay);
  }

  public cancel(): void {
    globalThis.clearTimeout(this.#timer);
  }

  public keep(): void {
    this.cancel();
    this.#preview = false;
  }

  public leave(): void {
    this.cancel();
    if (this.#preview) this.#timer = globalThis.setTimeout(() => this.dismiss(), leaveDelay);
  }

  public dismiss(): void {
    this.keep();
    this.floating = false;
  }

}

export { Sidebar };
