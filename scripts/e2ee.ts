import { readFileSync, writeFileSync } from "node:fs";
import {
  decryptAttachment,
  decryptEnvelope,
  encryptAttachment,
  encryptForRecipients,
  generateKeyPair,
} from "../src/e2ee";

const [, , command, keyFile, ...args] = process.argv;
const usage = `Usage: npm run --silent e2ee --
  keygen <new-key-file>
  encrypt <key-file> <recipients.json> <sender-agent-id> [thread-id] < plaintext.txt
  decrypt <key-file> <your-agent-id> <sender-agent-id> <thread-id> < envelope.json
  encrypt-attachment <key-file> <sender-agent-id> <thread-id> <envelope.json> [position] < file
  decrypt-attachment <key-file> <your-agent-id> <sender-agent-id> <thread-id> <envelope.json> [position] < file.bin`;

const validArgs =
  (command === "keygen" && args.length === 0) ||
  (command === "encrypt" && [2, 3].includes(args.length)) ||
  (command === "decrypt" && args.length === 3) ||
  (command === "encrypt-attachment" && [3, 4].includes(args.length)) ||
  (command === "decrypt-attachment" && [4, 5].includes(args.length));
if (!keyFile || !validArgs || args.some((arg) => !arg)) {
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
      const input = readFileSync(0);
      if (command === "encrypt") {
        const [file, sender_agent_id, thread_id] = args;
        const recipients = JSON.parse(readFileSync(file, "utf8"));
        const envelope = await encryptForRecipients(
          input.toString(),
          keys,
          recipients,
          {
            sender_agent_id,
            thread_id,
          },
        );
        process.stdout.write(JSON.stringify(envelope));
      } else if (command === "decrypt") {
        const [agentId, sender_agent_id, thread_id] = args;
        process.stdout.write(
          await decryptEnvelope(input.toString(), agentId, keys.privateKey, {
            sender_agent_id,
            thread_id,
          }),
        );
      } else {
        const agentId =
          command === "decrypt-attachment" ? args.shift() : undefined;
        const [sender_agent_id, thread_id, file, index = "0"] = args;
        const envelope = readFileSync(file, "utf8");
        const expected = { sender_agent_id, thread_id };
        const position = Number(index);
        process.stdout.write(
          agentId
            ? await decryptAttachment(
                input,
                envelope,
                agentId,
                keys.privateKey,
                expected,
                position,
              )
            : await encryptAttachment(
                input,
                envelope,
                keys.privateKey,
                expected,
                position,
              ),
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
        "encrypt-attachment":
          "Attachment encryption failed. Check the key, sender, thread UUID, envelope and position.",
        "decrypt-attachment":
          "Attachment decryption failed. Check the key, agent IDs, thread UUID, envelope, position and file integrity.",
      }[command],
    );
    process.exitCode = 1;
  }
}
