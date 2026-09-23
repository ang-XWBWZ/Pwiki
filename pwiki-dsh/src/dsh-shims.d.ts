declare module "@deepseek-ai/cordis" {
  export interface Context {
    tools: {
      register(definition: unknown): () => void;
    };
    provide(name: string, value: unknown): () => void;
    effect(callback: () => void | (() => void), label?: string): () => void;
  }
}

declare module "@deepseek-ai/dsh-tools" {
  export function defineTool(definition: unknown): any;
}

declare module "@deepseek-ai/dsh-client-runtime/client" {
  export interface ClientContext {
    slots: { inject(name: string, callback: () => unknown): unknown; register(spec: unknown, component: unknown): unknown };
  }
}

declare module "@deepseek-ai/dsh-client-ui-slots/client" {}
