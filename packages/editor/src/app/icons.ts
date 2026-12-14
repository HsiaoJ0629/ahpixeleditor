import { Component, computed, input } from '@angular/core';
import { iconPaths } from './icon-data';

@Component({
  selector: 'app-icon',
  template: `<svg viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path [attr.d]="paths().solid"/><path [attr.d]="paths().half" opacity=".5"/></svg>`,
})
export class Icon {
  readonly name = input.required<string>();
  readonly paths = computed(() => iconPaths(this.name()));
}
