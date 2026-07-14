


// A small async queue that feeds user chat messages into ONE long-lived
// query() session (streaming input mode), instead of spawning a fresh
// subprocess — and a fresh Playwright browser — per message.
export class UserMessageQueue implements AsyncIterable<any> {
  private pending: any[] = [];
  private resolvers: ((v: IteratorResult<any>) => void)[] = [];
  private closed = false;

  push(text: string) {
    const msg = { type: "user" as const, message: { role: "user" as const, content: text } };
    const resolver = this.resolvers.shift();
    if (resolver) resolver({ value: msg, done: false });
    else this.pending.push(msg);
  }

  close() {
    this.closed = true;
    for (const r of this.resolvers) r({ value: undefined, done: true });
    this.resolvers = [];
  }

  [Symbol.asyncIterator]() {
    return {
      next: (): Promise<IteratorResult<any>> => {
        if (this.pending.length > 0) return Promise.resolve({ value: this.pending.shift(), done: false });
        if (this.closed) return Promise.resolve({ value: undefined, done: true });
        return new Promise((resolve) => this.resolvers.push(resolve));
      },
    };
  }
}