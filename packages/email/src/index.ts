/** Email behind an interface: memory sink locally/CI, Brevo SMTP/API in staging/prod. */

export interface OutgoingEmail {
  to: string;
  subject: string;
  body: string;
}

export interface EmailSender {
  send(email: OutgoingEmail): Promise<void>;
}

/** Default everywhere except staging/prod — no real delivery, fully inspectable in tests. */
export class MemoryEmailSink implements EmailSender {
  readonly sent: OutgoingEmail[] = [];
  async send(email: OutgoingEmail): Promise<void> {
    this.sent.push(email);
  }
  to(address: string): OutgoingEmail[] {
    return this.sent.filter((e) => e.to === address);
  }
}

/** Placeholder for the Brevo sender (staging/prod only, P1 wires the interface). */
export class UnconfiguredEmailSender implements EmailSender {
  async send(): Promise<void> {
    throw new Error("real email sender not configured (Brevo lands with staging)");
  }
}
