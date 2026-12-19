import { CLOSE, SITL_PATH, SITL_PROTOCOL, encodeMessage, type SitlStatus } from './sitl-protocol.ts';

export type LinkState =
  /** `reason` says why a link that was up, or was tried, is now down. */
  | { phase: 'off'; reason: string | null }
  | { phase: 'connecting' }
  | { phase: 'on'; status: SitlStatus | null };

/** The parts of WebSocket this file uses, so tests can stand in for it. */
export type Socket = Pick<
  WebSocket,
  'readyState' | 'bufferedAmount' | 'send' | 'close' | 'onopen' | 'onclose' | 'onmessage' | 'binaryType'
>;

const OPEN = 1;

function closeReason(code: number, wasOpen: boolean): string {
  if (!wasOpen) return 'The local bridge did not answer. Start TXSIM with npm start.';
  switch (code) {
    case CLOSE.busy:
      return 'Another TXSIM window already has the link.';
    case CLOSE.stale:
      return 'The radio stopped producing channel data.';
    case CLOSE.policy:
      return 'The bridge refused the channel data.';
    case CLOSE.udp:
      return 'The bridge could not send UDP on this computer.';
    default:
      return 'The local bridge closed the link.';
  }
}

/** The page's end of the loopback link. Never reconnects by itself. */
export class SitlLink {
  state: LinkState = { phase: 'off', reason: null };
  #open: () => Socket;
  #onChange: (state: LinkState) => void;
  #socket: Socket | null = null;

  constructor(open: () => Socket, onChange: (state: LinkState) => void) {
    this.#open = open;
    this.#onChange = onChange;
  }

  connect(): void {
    if (this.#socket) return;
    const socket = this.#open();
    let wasOpen = false;
    socket.binaryType = 'arraybuffer';
    socket.onopen = () => {
      wasOpen = true;
      this.#set({ phase: 'on', status: null });
    };
    socket.onmessage = (message: MessageEvent) => {
      if (typeof message.data !== 'string') return;
      const status = JSON.parse(message.data) as SitlStatus;
      if (status.type === 'status') this.#set({ phase: 'on', status });
    };
    socket.onclose = (event: CloseEvent) => {
      if (this.#socket !== socket) return;
      this.#socket = null;
      this.#set({ phase: 'off', reason: closeReason(event.code, wasOpen) });
    };
    this.#socket = socket;
    this.#set({ phase: 'connecting' });
  }

  disconnect(reason: string | null = null): void {
    const socket = this.#socket;
    if (!socket) return;
    this.#socket = null;
    socket.onopen = socket.onmessage = socket.onclose = null;
    socket.close(1000);
    this.#set({ phase: 'off', reason });
  }

  /** Report why a link was not even tried. */
  refuse(reason: string): void {
    if (!this.#socket) this.#set({ phase: 'off', reason });
  }

  send(live: readonly number[], neutral: readonly number[]): void {
    const socket = this.#socket;
    // Skip a frame rather than queue it. Old stick positions are worthless.
    if (!socket || socket.readyState !== OPEN || socket.bufferedAmount > 0) return;
    socket.send(encodeMessage(live, neutral));
  }

  #set(state: LinkState): void {
    this.state = state;
    this.#onChange(state);
  }
}

export function openSitlSocket(): WebSocket {
  return new WebSocket(`ws://${location.host}${SITL_PATH}`, SITL_PROTOCOL);
}
