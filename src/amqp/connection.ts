import amqp, { type Channel, type ChannelModel } from 'amqplib';
import { RABBITMQ_URL, RECONNECT_DELAY_MS } from './config';

export interface ReconnectingConnectionOptions {
  /** Used in log lines, e.g. "worker" or "pdf client". */
  name: string;
  /** Defaults to RABBITMQ_URL. */
  url?: string;
  /** Creates the channels, queues and consumers on a new connection. Throwing counts as a failed attempt. */
  setup: (connection: ChannelModel) => Promise<void>;
  /** Called when a working connection is lost (not when an attempt fails). */
  onLost?: () => void;
  /** Defaults to amqplib's connect. Replaceable in tests. */
  connect?: (url: string) => Promise<ChannelModel>;
  /** Defaults to RECONNECT_DELAY_MS. */
  retryDelayMs?: number;
}

/**
 * Keeps a RabbitMQ connection alive. It never throws: a failed attempt is logged
 * and retried after `retryDelayMs`, and a lost connection is re-created the same way.
 */
export class ReconnectingConnection {
  private connection: ChannelModel | undefined;
  private retryTimer: NodeJS.Timeout | undefined;

  constructor(private readonly options: ReconnectingConnectionOptions) {}

  private get delayMs(): number {
    return this.options.retryDelayMs ?? RECONNECT_DELAY_MS;
  }

  /** Makes the first attempt right away. Returns without waiting for it. */
  start(): void {
    void this.attempt();
  }

  private async attempt(): Promise<void> {
    const { name, setup } = this.options;
    const connect =
      this.options.connect ?? ((url: string) => amqp.connect(url));
    let opened: ChannelModel | undefined;
    try {
      opened = await connect(this.options.url ?? RABBITMQ_URL);
      const connection = opened;
      // An 'error' event without a listener would crash the process
      connection.on('error', (error: Error) =>
        console.error(` [rabbitmq ${name}] connection error: ${error.message}`),
      );
      connection.on('close', () => this.lost(connection));
      await setup(connection);
      this.connection = connection;
      console.log(` [rabbitmq ${name}] connected`);
    } catch (error) {
      console.error(
        ` [rabbitmq ${name}] cannot connect: ${errorMessage(error)}. Retrying in ${this.delayMs / 1000} s`,
      );
      await opened?.close().catch(() => {}); // half set up: drop it
      this.scheduleRetry();
    }
  }

  private lost(connection: ChannelModel): void {
    if (this.connection !== connection) return; // failed attempt, or already handled
    this.connection = undefined;
    console.error(
      ` [rabbitmq ${this.options.name}] connection lost. Reconnecting in ${this.delayMs / 1000} s`,
    );
    this.options.onLost?.();
    this.scheduleRetry();
  }

  private scheduleRetry(): void {
    clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => void this.attempt(), this.delayMs);
  }
}

/**
 * A channel that errors or closes takes its connection down with it,
 * so the connection is re-created and the channel with it.
 */
export function watchChannel(
  connection: ChannelModel,
  channel: Channel,
  name: string,
): void {
  channel.on('error', (error: Error) =>
    console.error(` [rabbitmq ${name}] channel error: ${error.message}`),
  );
  channel.on('close', () => {
    connection.close().catch(() => {}); // already closing: nothing to do
  });
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
