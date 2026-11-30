import { Auth } from '../../auth/Auth';
import WS from 'ws';
import { Mw, RequestParameters } from '../../mw/Mw';
import { ControlCenterCommand } from '../../../common/ControlCenterCommand';
import { ACTION } from '../../../common/Action';
import { DeviceTrackerEvent } from '../../../types/DeviceTrackerEvent';
import { DeviceTrackerEventList } from '../../../types/DeviceTrackerEventList';
import { ControlCenter } from '../services/ControlCenter';
import ApplDeviceDescriptor from '../../../types/ApplDeviceDescriptor';
import { Multiplexer } from '../../../packages/multiplexer/Multiplexer';
import { ChannelCode } from '../../../common/ChannelCode';

export class DeviceTracker extends Mw {
    public static readonly TAG = 'IosDeviceTracker';
    public static readonly type = 'ios';
    private icc: ControlCenter = ControlCenter.getInstance();
    private readonly id: string;

    public static processChannel(ws: Multiplexer, code: string): Mw | undefined {
        if (code !== ChannelCode.ATRC) {
            return;
        }
        return new DeviceTracker(ws);
    }

    public static processRequest(ws: WS, params: RequestParameters): DeviceTracker | undefined {
        if (params.action !== ACTION.APPL_DEVICE_LIST) {
            return;
        }
        return new DeviceTracker(ws);
    }

    constructor(ws: WS | Multiplexer) {
        super(ws);

        this.id = this.icc.getId();
        this.icc
            .init()
            .then(() => {
                Auth.getInstance().on('permissionsChanged', this.refreshAccess);
                this.icc.on('device', this.sendDeviceMessage);
                this.buildAndSendMessage(this.icc.getDevices());
            })
            .catch((error: Error) => {
                console.error(`[${DeviceTracker.TAG}] Error: ${error.message}`);
            });
    }

    private sendDeviceMessage = (device: ApplDeviceDescriptor): void => {
        if (!Auth.getInstance().canUse(this.ws, device.udid)) return;
        const data: DeviceTrackerEvent<ApplDeviceDescriptor> = {
            device: { ...device, accessUsers: Auth.getInstance().getDeviceUsers(this.ws, device.udid) },
            id: this.id,
            name: this.icc.getName(),
        };
        this.sendMessage({
            id: -1,
            type: 'device',
            data,
        });
    };

    private buildAndSendMessage = (list: ApplDeviceDescriptor[]): void => {
        const data: DeviceTrackerEventList<ApplDeviceDescriptor> = {
            list: list
                .filter((device) => Auth.getInstance().canUse(this.ws, device.udid))
                .map((device) => ({ ...device, accessUsers: Auth.getInstance().getDeviceUsers(this.ws, device.udid) })),
            id: this.id,
            name: this.icc.getName(),
        };
        this.sendMessage({
            id: -1,
            type: 'devicelist',
            data,
        });
    };

    protected onSocketMessage(event: WS.MessageEvent): void {
        let command: ControlCenterCommand;
        try {
            command = ControlCenterCommand.fromJSON(event.data.toString());
        } catch (error: any) {
            console.error(`[${DeviceTracker.TAG}], Received message: ${event.data}. Error: ${error.message}`);
            return;
        }
        if (!Auth.getInstance().canUse(this.ws, command.getUdid())) return;
        this.icc.runCommand(command).catch((error) => {
            console.error(`[${DeviceTracker.TAG}], Received message: ${event.data}. Error: ${error.message}`);
        });
    }

    private refreshAccess = (): void => {
        this.buildAndSendMessage(this.icc.getDevices());
    };

    public release(): void {
        Auth.getInstance().off('permissionsChanged', this.refreshAccess);
        super.release();
        this.icc.off('device', this.sendDeviceMessage);
    }
}
