import { botPaths, readBotSigner, spotAssets } from './taira-profile.mjs';
import { setSpendingLimits } from './mcp-budget.ts';
import { canonicalizeQuantity } from '../src/services/amounts.ts';

async function main() {
  const args = process.argv.slice(2);
  const replace = args.at(-1) === '--replace';
  if (replace) args.pop();
  const feeCap = args.at(-2) === '--max-fee-xor'
    ? canonicalizeQuantity(args.splice(-2)[1], 9, 'Fee cap', { allowZero: true }) : undefined;
  if (args.length < 1 || args.length > 2) {
    throw new Error('Usage: npm run mcp:taira:budget -- MAX_XOR [MAX_USDT] [--max-fee-xor AMOUNT] [--replace]');
  }
  const xor = canonicalizeQuantity(args[0], 9, 'XOR ceiling', { allowZero: true });
  const usdt = canonicalizeQuantity(args[1] ?? '0', 0, 'USDT ceiling', { allowZero: true });
  const paths = botPaths({ ...process.env, SORASWAP_MCP_PROFILE: 'taira' }, 'testnet');
  const signer = await readBotSigner(paths.client, 'testnet', 'taira').catch(() => {
    throw new Error('Check the private Taira bot configuration and key.');
  });
  signer.privateKey.fill(0);
  const owner = { authority: signer.authority, networkId: signer.networkId.toString() };
  setSpendingLimits(paths.budget, owner, {
    [spotAssets.XOR]: xor,
    [spotAssets.USDT]: usdt
  }, replace, feeCap === undefined ? undefined : { [spotAssets.XOR]: feeCap });
  if (feeCap !== undefined) console.log(`Network fee cap per swap is ${feeCap} XOR.`);
  console.log(`Taira spending limits including fees are now ${xor} XOR and ${usdt} test USDT.`);
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
