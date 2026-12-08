import type { WaypointOptions } from '@flyxc/common';

type ScreenPosition = { x: number; y: number };

export class WaypointLabels {
  readonly element = document.createElement('div');
  private readonly buttons = new Map<number, HTMLButtonElement>();

  constructor(private readonly editName: (index: number) => void) {
    this.element.className = 'waypoint-labels';
  }

  update(
    options: readonly (WaypointOptions | null)[],
    project: (index: number) => ScreenPosition | null | undefined,
  ): void {
    for (const [index, button] of this.buttons) {
      if (!options[index]?.name) {
        button.remove();
        this.buttons.delete(index);
      }
    }

    options.forEach((option, index) => {
      const name = option?.name;
      if (!name) {
        return;
      }
      const position = project(index);
      let button = this.buttons.get(index);
      if (!button) {
        button = document.createElement('button');
        button.type = 'button';
        button.className = 'waypoint-label';
        button.addEventListener('click', () => this.editName(index));
        this.element.append(button);
        this.buttons.set(index, button);
      }
      if (button.textContent !== name) {
        button.textContent = name;
        button.title = name;
        button.setAttribute('aria-label', `Edit waypoint: ${name}`);
      }
      button.hidden = !position;
      if (position) {
        button.style.left = `${position.x}px`;
        button.style.top = `${position.y}px`;
      }
    });
  }
}
