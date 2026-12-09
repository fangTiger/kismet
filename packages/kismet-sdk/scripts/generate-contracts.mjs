import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { URL } from 'node:url';

const contracts = new URL('../../../contracts/', import.meta.url);
const generated = new URL('../src/generated/', import.meta.url);
const header = '// 此文件由 pnpm --filter kismet-sdk generate 生成。\n';

async function readJson(path, reviver) {
  return JSON.parse(await readFile(new URL(path, contracts), 'utf8'), reviver);
}

async function readDeployment(path) {
  const source = await readJson(path, (_key, value, context) => {
    // 部署记录中的 uint256 有时是 JSON 数字，必须在产生浮点误差前取原始字面量。
    if (typeof value === 'number' && !Number.isSafeInteger(value)) {
      return BigInt(context.source);
    }
    return value;
  });
  const { addresses, config } = source;
  if (
    source.chainId !== 5042002 ||
    !Array.isArray(config.curveParams) ||
    config.curveParams.length !== 8 ||
    !Object.values({ ...addresses, collateral: config.collateral }).every(
      (address) =>
        typeof address === 'string' && /^0x[0-9a-f]{40}$/i.test(address),
    )
  ) {
    throw new Error(`部署记录格式无效：${path}`);
  }
  return {
    ...source,
    config: {
      ...config,
      curveParams: config.curveParams.map(BigInt),
      protocolFeeRate: BigInt(config.protocolFeeRate),
    },
  };
}

function toLiteral(value, indent = '') {
  if (typeof value === 'bigint') return `${value}n`;
  if (Array.isArray(value))
    return `[${value.map((item) => toLiteral(item)).join(', ')}]`;
  if (typeof value === 'object' && value !== null) {
    const next = `${indent}  `;
    const entries = Object.keys(value)
      .sort()
      .map(
        (key) =>
          `${next}${JSON.stringify(key)}: ${toLiteral(value[key], next)},`,
      );
    return `{\n${entries.join('\n')}\n${indent}}`;
  }
  return JSON.stringify(value);
}

const abiFiles = (await readdir(new URL('abi/', contracts)))
  .filter((file) => file.endsWith('.json'))
  .sort();
const [release, drill, blitz, ...abis] = await Promise.all([
  readDeployment('deployments/5042002.json'),
  readDeployment('deployments/5042002.drill.json'),
  readJson('deployments/5042002.blitz.json', (key, value, context) =>
    key === 'pricePrecision' || key === 'priceUpperBound'
      ? BigInt(context?.source ?? value)
      : value,
  ),
  ...abiFiles.map((file) => readJson(`abi/${file}`)),
]);

const abiExports = abiFiles.map((file, index) => {
  const abi = abis[index];
  if (!Array.isArray(abi)) throw new Error(`ABI 格式无效：${file}`);
  const name = file
    .slice(0, -5)
    .replace(/^[A-Z]+(?=[A-Z][a-z])|^[A-Z]/, (prefix) => prefix.toLowerCase());
  const rows = abi.map((item) => `  ${JSON.stringify(item)},`).join('\n');
  return `export const ${name}Abi = [\n${rows}\n] as const satisfies Abi;\n`;
});

const deployments = `${header}import type { Address } from 'viem';\n\nexport const deployments = ${toLiteral({ release, drill })} as const satisfies Record<\n  'release' | 'drill',\n  { addresses: Record<string, Address>; [key: string]: unknown }\n>;\n`;
const abi = `${header}import type { Abi } from 'viem';\n\n${abiExports.join('\n')}`;
await mkdir(generated, { recursive: true });
await Promise.all([
  writeFile(new URL('deployments.ts', generated), deployments),
  writeFile(
    new URL('blitz-deployment.ts', generated),
    `${header}export const blitzDeployment = ${toLiteral(blitz)} as const;\n`,
  ),
  writeFile(new URL('abis.ts', generated), abi),
]);
