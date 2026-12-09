import { Component, effect, input, signal } from '@angular/core';

@Component({
  selector: 'app-typewriter',
  // Assistive technology gets the complete text once while the visible copy animates.
  template: `
    <span class="visually-hidden">{{ text() }}</span>
    <span aria-hidden="true">{{ visibleText() }}@if (typing()) {<span class="typewriter-caret"></span>}</span>
  `,
  styles: `
    .visually-hidden {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip-path: inset(50%);
      white-space: nowrap;
    }
    .typewriter-caret {
      display: inline-block;
      width: 2px;
      height: .9em;
      background: var(--green);
      vertical-align: -.12em;
      margin-inline-start: 2px;
    }
  `
})
/** Reveals already-received explanation text at a bounded pace. */
export class TypewriterComponent {
  readonly text = input.required<string>();
  readonly enabled = input(false);
  readonly delay = input(0);
  readonly visibleText = signal('');
  readonly typing = signal(false);

  /** Start a new reveal when the text or reveal settings change. */
  constructor() {
    effect((onCleanup) => {
      const text = this.text();
      const delay = this.delay();
      const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
      this.typing.set(false);
      if (!this.enabled() || !text || motion.matches) {
        this.visibleText.set(text);
        return;
      }

      // Iterate by Unicode code point to avoid splitting surrogate pairs during the reveal.
      const characters = Array.from(text);
      const duration = Math.min(900, Math.max(180, characters.length * 12));
      const start = performance.now() + delay;
      let frame = 0;
      let count = 0;
      this.visibleText.set('');

      // Complete the visual copy immediately if reduced motion is enabled mid-animation.
      const finish = () => {
        cancelAnimationFrame(frame);
        this.visibleText.set(text);
        this.typing.set(false);
      };
      // Use elapsed time so slower devices can skip frames without extending the animation.
      const reveal = (now: number) => {
        const next = Math.min(characters.length, Math.floor((now - start) / duration * characters.length));
        if (next >= characters.length) {
          finish();
          return;
        }
        if (next > count) {
          count = next;
          this.typing.set(true);
          this.visibleText.set(characters.slice(0, count).join(''));
        }
        frame = requestAnimationFrame(reveal);
      };
      const updatePreference = (event: MediaQueryListEvent) => {
        if (event.matches) finish();
      };
      motion.addEventListener('change', updatePreference);
      frame = requestAnimationFrame(reveal);
      // Cancel callbacks when the input changes or the user navigates away from the review.
      onCleanup(() => {
        cancelAnimationFrame(frame);
        motion.removeEventListener('change', updatePreference);
      });
    });
  }
}
