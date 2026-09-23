import type { ClientContext } from '@deepseek-ai/dsh-client-runtime/client'

export const inject = ['connection']

/** Browser half currently stays inert; the previous full-screen overlay was removed. */
export function apply(_ctx: ClientContext): void {
  // UI will return after it is rebuilt as a non-blocking, theme-aware surface.
}
