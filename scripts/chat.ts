/** Talk to a running Genie from the terminal: npx tsx scripts/chat.ts '{"diet":"veg","city":"Pune"}' "message" "message" ... */
import { chat, getToken } from '../evals/client.ts';

const [profile = '{}', ...messages] = process.argv.slice(2);
const token = await getToken(JSON.parse(profile));
for (const message of messages) {
  const turn = await chat(token, message);
  console.log(`\n> ${message}`);
  for (const part of turn.parts) {
    if (part.type === 'tool')
      console.log(`  [${part.ok ? 'ok' : 'refused'}] ${part.name} ${JSON.stringify(part.args)} → ${part.summary}`);
    if (part.type === 'options')
      console.log(`  options: ${part.options.map((o) => `${o.name} ₹${o.price}`).join(' | ')}`);
    if (part.type === 'chips') console.log(`  chips: ${part.chips.join(' | ')}`);
  }
  console.log(turn.reply);
}
