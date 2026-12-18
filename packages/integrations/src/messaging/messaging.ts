/**
 * Messaging provider interface (SMS, WhatsApp, email). The real provider is chosen in Q-70 and
 * arrives with notifications; until then only the mock and "off" exist.
 */
export interface OutboundMessage {
  /** Destination phone or email. Adapters must never log it in full. */
  to: string;
  channel: 'sms' | 'whatsapp' | 'email';
  templateCode: string;
  /** Rendered text. Never contains identity numbers (§24.3 notifications). */
  body: string;
}

export interface MessagingProvider {
  readonly name: string;
  readonly isMock: boolean;
  send(message: OutboundMessage): Promise<{ providerReference: string }>;
}

/** Records messages in memory so development and tests can read them. Labelled mock; refused in production. */
export class MockMessaging implements MessagingProvider {
  readonly name = 'mock-messaging';
  readonly isMock = true;
  private readonly sent: OutboundMessage[] = [];

  async send(message: OutboundMessage): Promise<{ providerReference: string }> {
    this.sent.push(message);
    return { providerReference: `MOCK-${this.sent.length}` };
  }

  /** Development and tests only. */
  outbox(): readonly OutboundMessage[] {
    return this.sent;
  }
}

/** Messaging switched off: sending fails loudly, so a caller can never believe a message went out. */
export class DisabledMessaging implements MessagingProvider {
  readonly name = 'messaging-off';
  readonly isMock = false;
  async send(): Promise<never> {
    throw new MessagingDisabledError();
  }
}

export class MessagingDisabledError extends Error {
  constructor() {
    super('Messaging is switched off; no message was sent');
  }
}
