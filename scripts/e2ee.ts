import { readFileSync, writeFileSync } from "node:fs";
import {
  decryptEnvelope,
  encryptForRecipients,
  generateKeyPair,
} from "../src/e2ee";

const [, , command, keyFile, arg, sender_agent_id, thread_id, ...extra] =
  process.argv;
const usage = `Usage: npm run --silent e2ee --
  keygen <new-key-file>
  encrypt <key-file> <recipients.json> <sender-agent-id> [thread-id] < plaintext.txt
  decrypt <key-file> <your-agent-id> <sender-agent-id> <thread-id> < envelope.json`;

const validArgs =
  (command === "keygen" && arg === undefined) ||
  (command === "encrypt" && arg && sender_agent_id) ||
  (command === "decrypt" && arg && sender_agent_id && thread_id);
if (!keyFile || !validArgs || extra.length) {
  console.error(usage);
  process.exitCode = 1;
} else {
  try {
    if (command === "keygen") {
      const keys = await generateKeyPair();
      writeFileSync(keyFile, JSON.stringify(keys), { mode: 0o600, flag: "wx" });
      console.log(keys.publicKey);
    } else {
      const keys = JSON.parse(readFileSync(keyFile, "utf8"));
      const input = readFileSync(0, "utf8");
      if (command === "encrypt") {
        const recipients = JSON.parse(readFileSync(arg, "utf8"));
        const envelope = await encryptForRecipients(input, keys, recipients, {
          sender_agent_id,
          thread_id,
        });
        process.stdout.write(JSON.stringify(envelope));
      } else {
        process.stdout.write(
          await decryptEnvelope(input, arg, keys.privateKey, {
            sender_agent_id,
            thread_id,
          }),
        );
      }
    }
  } catch {
    // A JSON parser error can include part of the key file or input.
    console.error(
      {
        keygen: "Key generation failed. Use a new path in a private directory.",
        encrypt:
          "Encryption failed. Check the key file, sender, recipients and optional thread UUID.",
        decrypt:
          "Decryption failed. Check the key file, agent IDs, thread UUID and envelope integrity.",
      }[command],
    );
    process.exitCode = 1;
  }
}
