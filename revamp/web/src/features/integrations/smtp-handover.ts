import "server-only";
import type { Transporter } from "nodemailer";

/**
 * Nodemailer reports a refused connection and a drop after DATA with the same
 * error command. It only opens the message stream once the server accepted the
 * login, so that moment separates "never sent" from "possibly accepted".
 * `handedOver` stays undefined for a transport that cannot be observed.
 */
export function trackHandover(transport: Pick<Transporter, "use">): { handedOver: boolean | undefined } {
  const state: { handedOver: boolean | undefined } = { handedOver: undefined };
  if (typeof transport.use !== "function") return state;
  state.handedOver = false;
  transport.use("stream", (mail, callback) => {
    const message = mail.message;
    if (!message) {
      state.handedOver = undefined;
      return callback();
    }
    const open = message.createReadStream.bind(message);
    message.createReadStream = (...options: Parameters<typeof open>) => {
      state.handedOver = true;
      return open(...options);
    };
    callback();
  });
  return state;
}
