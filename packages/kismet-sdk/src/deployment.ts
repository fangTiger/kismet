import { deployments } from './generated/deployments.js';

export type DeploymentName = keyof typeof deployments;
export type Deployment = (typeof deployments)[DeploymentName];

export function getDeployment<Name extends DeploymentName>(
  name: Name,
): (typeof deployments)[Name] {
  return deployments[name];
}

export function getDeploymentFromEnv(
  env: Readonly<Record<string, string | undefined>> = typeof process ===
  'undefined'
    ? {}
    : process.env,
): Deployment {
  const name = env.KISMET_DEPLOYMENT ?? 'release';
  if (name !== 'release' && name !== 'drill') {
    throw new RangeError('KISMET_DEPLOYMENT 必须为 release 或 drill');
  }
  return getDeployment(name);
}
