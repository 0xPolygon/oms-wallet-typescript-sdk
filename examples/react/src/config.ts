interface DemoEnvironment {
  readonly id: DemoEnvironmentId;
  readonly label: string;
  readonly publishableKey: string;
  /** The X app's OAuth client ID, for a project with Sign in with X configured. */
  readonly xClientId?: string;
}

export type DemoEnvironmentId = 'production' | 'development' | 'development-x' | 'staging';

const xEnvironment = localXEnvironment();

export const DEMO_ENVIRONMENTS: ReadonlyArray<DemoEnvironment> = [
  {
    id: 'production',
    label: 'Production sandbox',
    publishableKey: 'pk_sdbx_01m2mwxcn8p59_01m2n33tshe52vt5jyjyt0kc6g'
  },
  {
    id: 'development',
    label: 'Development sandbox',
    publishableKey: 'pk_dev_sdbx_01kqa06hyyetj_01kv5zt5s3eke9038q8y67jdvj'
  },
  ...(xEnvironment ? [xEnvironment] : []),
  {
    id: 'staging',
    label: 'Staging sandbox',
    publishableKey: 'pk_stg_sdbx_01m3a4z4ect1b_01m3a5d1eaffavebejndwsny90'
  }
];

const DEMO_ENVIRONMENT_STORAGE_KEY = 'oms-react-example-environment';
const DEFAULT_DEMO_ENVIRONMENT_ID: DemoEnvironmentId = 'development';

export const SELECTED_DEMO_ENVIRONMENT =
  DEMO_ENVIRONMENTS.find((environment) => environment.id === storedDemoEnvironmentId()) ??
  DEMO_ENVIRONMENTS.find((environment) => environment.id === DEFAULT_DEMO_ENVIRONMENT_ID)!;

export const PUBLISHABLE_KEY = SELECTED_DEMO_ENVIRONMENT.publishableKey;

export const X_CLIENT_ID = SELECTED_DEMO_ENVIRONMENT.xClientId;

export function selectDemoEnvironment(id: DemoEnvironmentId): void {
  globalThis.localStorage.setItem(DEMO_ENVIRONMENT_STORAGE_KEY, id);
}

function storedDemoEnvironmentId(): string | null {
  return globalThis.localStorage.getItem(DEMO_ENVIRONMENT_STORAGE_KEY);
}

// X bills per active user, so X sign-in is offered only on a local dev server, configured from
// examples/react/.env.local, which git ignores.
function localXEnvironment(): DemoEnvironment | undefined {
  const publishableKey = import.meta.env.VITE_X_PUBLISHABLE_KEY;
  const xClientId = import.meta.env.VITE_X_CLIENT_ID;
  const isLocal = ['localhost', '127.0.0.1'].includes(globalThis.location.hostname);
  if (!import.meta.env.DEV || !isLocal || !publishableKey || !xClientId) return undefined;
  return {
    id: 'development-x',
    label: 'Development sandbox with X',
    publishableKey,
    xClientId
  };
}
