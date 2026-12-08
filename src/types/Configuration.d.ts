import * as https from 'https';

export type OperatingSystem = 'android' | 'ios';

export interface HostItem {
    type: OperatingSystem;
    secure: boolean;
    hostname: string;
    port: number;
    useProxy?: boolean;
}

export interface HostsItem {
    type: OperatingSystem | OperatingSystem[];
    secure: boolean;
    hostname: string;
    port: number;
    useProxy?: boolean;
}

export type ExtendedServerOption = https.ServerOptions & {
    certPath?: string;
    keyPath?: string;
};

export interface ServerItem {
    secure: boolean;
    port: number;
    options?: ExtendedServerOption;
    redirectToSecure?:
        | {
              port?: number;
              host?: string;
          }
        | boolean;
}

// The configuration file must contain a single object with this structure
export interface Configuration {
    auth?: KeycloakConfiguration;
    homeAssistant?: HomeAssistantConfiguration;
    server?: ServerItem[];
    runApplTracker?: boolean;
    announceApplTracker?: boolean;
    runGoogTracker?: boolean;
    announceGoogTracker?: boolean;
    remoteHostList?: HostsItem[];
}

export interface KeycloakConfiguration {
    enabled?: boolean;
    issuer?: string;
    clientId?: string;
    clientSecret?: string;
    publicUrl?: string;
    permissionsFile?: string;
    adminRole?: string;
    userRole?: string;
}

export interface HomeAssistantConfiguration {
    enabled?: boolean;
    url?: string;
    token?: string;
    mappingsFile?: string;
}
