export interface BaseDeviceDescriptor {
    udid: string;
    state: string;
    accessUsers?: { sub: string; name: string; picture?: string }[];
}
