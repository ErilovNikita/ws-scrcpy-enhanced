import { addDeviceAccessAvatars } from '../../ui/DeviceAccess';
import { authenticationEnabled } from '../../auth';
import { CONNECT_ADB_DEVICE } from '../../../common/AdbNetwork';
import { createDeviceStatus } from './DeviceStatus';
import '../../../style/devicelist.css';
import { BaseDeviceTracker } from '../../client/BaseDeviceTracker';
import { SERVER_PORT } from '../../../common/Constants';
import { ACTION } from '../../../common/Action';
import GoogDeviceDescriptor from '../../../types/GoogDeviceDescriptor';
import { ControlCenterCommand } from '../../../common/ControlCenterCommand';
import { StreamClientScrcpy } from './StreamClientScrcpy';
import SvgImage from '../../ui/SvgImage';
import { html } from '../../ui/HtmlTag';
import Util from '../../Util';
import { Attribute } from '../../Attribute';
import { DeviceState } from '../../../common/DeviceState';
import { Message } from '../../../types/Message';
import { ParamsDeviceTracker } from '../../../types/ParamsDeviceTracker';
import { HostItem } from '../../../types/Configuration';
import { ChannelCode } from '../../../common/ChannelCode';
import { Tool } from '../../client/Tool';
import AndroidLogoPNG from '../../../public/images/logo/android.png';

type Field = keyof GoogDeviceDescriptor | ((descriptor: GoogDeviceDescriptor) => string);
type DescriptionColumn = { title: string; field: Field };

const DESC_COLUMNS: DescriptionColumn[] = [
    {
        title: 'Net Interface',
        field: 'interfaces',
    },
    {
        title: 'Server PID',
        field: 'pid',
    },
];

export class DeviceTracker extends BaseDeviceTracker<GoogDeviceDescriptor, never> {
    public static readonly ACTION = ACTION.GOOG_DEVICE_LIST;
    public static readonly CREATE_DIRECT_LINKS = true;
    private static instancesByUrl: Map<string, DeviceTracker> = new Map();
    protected static tools: Set<Tool> = new Set();
    protected tableId = 'goog_device_list';
    private pendingConnections = new Map<
        number,
        { resolve: (message: string) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }
    >();

    protected connectNetworkDevice(host: string, port: number): Promise<string> {
        if (!this.hasConnection() || !this.ws) {
            return Promise.reject(new Error('Нет связи с сервером. Дождитесь восстановления соединения.'));
        }
        const id = this.getNextId();
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                this.pendingConnections.delete(id);
                reject(
                    new Error(
                        'Сервер не ответил за 30 секунд. Проверьте IP-адрес, порт и доступность устройства. Подключение на сервере может ещё завершиться.',
                    ),
                );
            }, 30000);
            this.pendingConnections.set(id, { resolve, reject, timer });
            try {
                this.ws?.send(JSON.stringify({ id, type: CONNECT_ADB_DEVICE, data: { host, port } }));
            } catch (error) {
                clearTimeout(timer);
                this.pendingConnections.delete(id);
                reject(error);
            }
        });
    }

    protected onSocketMessage(event: MessageEvent): void {
        let message: Message;
        try {
            message = JSON.parse(event.data);
        } catch (_) {
            super.onSocketMessage(event);
            return;
        }
        if (message.type === CONNECT_ADB_DEVICE) {
            const pending = this.pendingConnections.get(message.id);
            if (pending) {
                clearTimeout(pending.timer);
                this.pendingConnections.delete(message.id);
                const data = message.data as { success: boolean; message: string };
                if (data.success) {
                    pending.resolve(data.message);
                } else {
                    pending.reject(new Error(data.message));
                }
            }
            return;
        }
        super.onSocketMessage(event);
    }

    private rejectPendingConnections(): void {
        this.pendingConnections.forEach(({ reject, timer }) => {
            clearTimeout(timer);
            reject(new Error('Соединение с сервером закрыто. Проверьте список устройств перед повторной попыткой.'));
        });
        this.pendingConnections.clear();
    }

    protected onSocketClose(event: CloseEvent): void {
        this.rejectPendingConnections();
        super.onSocketClose(event);
    }

    public static start(hostItem: HostItem): DeviceTracker {
        const url = this.buildUrlForTracker(hostItem).toString();
        let instance = this.instancesByUrl.get(url);
        if (!instance) {
            instance = new DeviceTracker(hostItem, url);
        }
        return instance;
    }

    public static getInstance(hostItem: HostItem): DeviceTracker {
        return this.start(hostItem);
    }

    protected constructor(params: HostItem, directUrl: string) {
        super({ ...params, action: DeviceTracker.ACTION }, directUrl);
        DeviceTracker.instancesByUrl.set(directUrl, this);
        this.buildDeviceTable();
        this.openNewConnection();
    }

    protected onSocketOpen(): void {
        // nothing here;
    }

    protected setIdAndHostName(id: string, hostName: string): void {
        super.setIdAndHostName(id, hostName);
        for (const value of DeviceTracker.instancesByUrl.values()) {
            if (value.id === id && value !== this) {
                console.warn(
                    `Tracker with url: "${this.url}" has the same id(${this.id}) as tracker with url "${value.url}"`,
                );
                console.warn(`This tracker will shut down`);
                this.destroy();
            }
        }
    }

    onInterfaceSelected = (event: Event): void => {
        const selectElement = event.currentTarget as HTMLSelectElement;
        const option = selectElement.selectedOptions[0];
        const url = decodeURI(option.getAttribute(Attribute.URL) || '');
        const name = option.getAttribute(Attribute.NAME) || '';
        const fullName = decodeURIComponent(selectElement.getAttribute(Attribute.FULL_NAME) || '');
        const udid = selectElement.getAttribute(Attribute.UDID) || '';
        const card = selectElement.closest<HTMLElement>('.device');
        if (card) {
            this.refreshStreamLink(card, udid, url);
        }
        this.updateLink({ url, name, fullName, udid, store: true });
    };

    private refreshStreamLink(card: HTMLElement, udid: string, selectedUrl?: string): void {
        const streamLink = card.querySelector<HTMLAnchorElement>('.device-stream-link');
        const streamSelect = Array.from(card.querySelectorAll<HTMLSelectElement>('select')).find(
            (select) => select.getAttribute(Attribute.UDID) === udid,
        );
        const streamUrl = selectedUrl || streamSelect?.selectedOptions[0]?.getAttribute(Attribute.URL);
        const preferredPlayer = StreamClientScrcpy.getPreferredPlayerName(udid);
        const player =
            StreamClientScrcpy.getPlayers().find((item) => item.playerFullName === preferredPlayer) ||
            StreamClientScrcpy.getPlayers()[0];
        if (streamLink && streamUrl && player) {
            const ws = selectedUrl === undefined ? decodeURI(streamUrl) : selectedUrl;
            streamLink.href = this.getStreamHref(udid, player.playerCodeName, ws);
        }
    }

    private getStreamHref(udid: string, player: string, ws: string): string {
        const link = DeviceTracker.buildLink(
            { action: ACTION.STREAM_SCRCPY, udid, player, ws },
            'Open stream',
            this.params,
        );
        return link.href;
    }

    private updateLink(params: { url: string; name: string; fullName: string; udid: string; store: boolean }): void {
        const { url, name, fullName, udid, store } = params;
        const playerTds = document.getElementsByName(
            encodeURIComponent(`${DeviceTracker.AttributePrefixPlayerFor}${fullName}`),
        );
        if (typeof udid !== 'string') {
            return;
        }
        if (store) {
            const localStorageKey = DeviceTracker.getLocalStorageKey(fullName || '');
            if (localStorage && name) {
                localStorage.setItem(localStorageKey, name);
            }
        }
        const webrtcAction = ACTION.STREAM_WEBRTC;
        playerTds.forEach((item) => {
            item.innerHTML = '';
            const playerFullName = item.getAttribute(DeviceTracker.AttributePlayerFullName);
            const playerCodeName = item.getAttribute(DeviceTracker.AttributePlayerCodeName);
            if (!playerFullName || !playerCodeName) {
                return;
            }
            const link = DeviceTracker.buildLink(
                {
                    action: webrtcAction,
                    udid,
                    player: decodeURIComponent(playerCodeName),
                    ws: url,
                },
                decodeURIComponent(playerFullName),
                this.params,
            );
            link.classList.remove('link-stream-webrtc');
            link.classList.add('device-player-launch');
            link.title = `Open ${decodeURIComponent(playerFullName)} via WebRTC`;
            item.appendChild(link);
            item.classList.add('device-player-card');
        });
    }

    onActionButtonClick = (event: MouseEvent): void => {
        const button = event.currentTarget as HTMLButtonElement;
        const udid = button.getAttribute(Attribute.UDID);
        const pidString = button.getAttribute(Attribute.PID) || '';
        const command = button.getAttribute(Attribute.COMMAND) as string;
        const pid = parseInt(pidString, 10);
        const data: Message = {
            id: this.getNextId(),
            type: command,
            data: {
                udid: typeof udid === 'string' ? udid : undefined,
                pid: isNaN(pid) ? undefined : pid,
            },
        };

        if (this.ws && this.ws.readyState === this.ws.OPEN) {
            this.ws.send(JSON.stringify(data));
        }
    };

    private static getLocalStorageKey(udid: string): string {
        return `device_list::${udid}::interface`;
    }

    protected static createUrl(params: ParamsDeviceTracker, udid = ''): URL {
        const secure = !!params.secure;
        const hostname = params.hostname || location.hostname;
        const port = typeof params.port === 'number' ? params.port : secure ? 443 : 80;
        const urlObject = this.buildUrl({ ...params, secure, hostname, port });
        if (udid) {
            urlObject.searchParams.set('action', ACTION.PROXY_ADB);
            urlObject.searchParams.set('remote', `tcp:${SERVER_PORT.toString(10)}`);
            urlObject.searchParams.set('udid', udid);
        }
        return urlObject;
    }

    protected static createInterfaceOption(name: string, url: string): HTMLOptionElement {
        const optionElement = document.createElement('option');
        optionElement.setAttribute(Attribute.URL, url);
        optionElement.setAttribute(Attribute.NAME, name);
        optionElement.innerText = 'Proxy over ADB';
        return optionElement;
    }

    private static titleToClassName(title: string): string {
        return title.toLowerCase().replace(/\s/g, '_');
    }

    protected buildDeviceRow(tbody: Element, device: GoogDeviceDescriptor): void {
        let selectedInterfaceUrl = '';
        let selectedInterfaceName = '';
        const blockClass = 'desc-block';
        const fullName = `${this.id}_${Util.escapeUdid(device.udid)}`;
        const isActive = device.state === DeviceState.DEVICE;
        let hasPid = false;
        const servicesId = `device_services_${fullName}`;
        const row = html`<div class="device ${isActive ? 'active' : 'not-active'}">
            <div class="device-header device-header-list">
                <div class="device-avatar device-avatar-android" aria-hidden="true">
                    <img class="device-platform-icon" src="${AndroidLogoPNG}" alt="" />
                </div>
                <div class="device-details">
                    <div class="device-name-row">
                        <div class="device-name">
                            ${device['ro.product.manufacturer']} ${device['ro.product.model']}
                        </div>
                    </div>
                    <div class="device-version-tags">
                        <span class="release-version">Android ${device['ro.build.version.release']}</span>
                        <span class="device-metadata-separator" aria-hidden="true">·</span>
                        <span class="sdk-version">SDK ${device['ro.build.version.sdk']}</span>
                    </div>
                    <div class="device-serial">${device.udid}</div>
                </div>
                <div class="device-state" title="State: ${device.state}"></div>
                <div class="device-settings-row"></div>
            </div>
            <div id="${servicesId}" class="services"></div>
        </div>`.content;
        row.querySelector('.device-name-row')?.appendChild(createDeviceStatus(isActive ? device.status : undefined));
        addDeviceAccessAvatars(row, device.accessUsers);
        const services = row.getElementById(servicesId);
        if (!services) {
            return;
        }

        DeviceTracker.tools.forEach((tool) => {
            const entry = tool.createEntryForDeviceList(device, blockClass, this.params);
            if (entry) {
                if (Array.isArray(entry)) {
                    entry.forEach((item) => {
                        item && services.appendChild(item);
                    });
                } else {
                    services.appendChild(entry);
                }
            }
        });

        const streamEntry = StreamClientScrcpy.createEntryForDeviceList(device, blockClass, fullName, this.params);
        streamEntry && services.appendChild(streamEntry);

        DESC_COLUMNS.forEach((item) => {
            const { title } = item;
            const fieldName = item.field;
            let value: string;
            if (typeof item.field === 'string') {
                value = '' + device[item.field];
            } else {
                value = item.field(device);
            }
            const td = document.createElement('div');
            const label = document.createElement('span');
            label.className = 'device-setting-label';
            label.innerText = fieldName === 'interfaces' ? 'Connection method' : 'Server PID';
            const settingIcon = SvgImage.create(
                fieldName === 'interfaces' ? SvgImage.Icon.CONNECTION : SvgImage.Icon.SERVER,
            );
            settingIcon.setAttribute('aria-hidden', 'true');
            label.prepend(settingIcon);
            td.appendChild(label);
            td.classList.add(DeviceTracker.titleToClassName(title), blockClass);
            services.appendChild(td);
            if (fieldName === 'pid') {
                td.classList.add('device-server-card');
                hasPid = value !== '-1';
                const actionButton = document.createElement('button');
                actionButton.className = 'action-button kill-server-button';
                actionButton.setAttribute(Attribute.UDID, device.udid);
                actionButton.setAttribute(Attribute.PID, value);
                let command: string;
                if (isActive) {
                    actionButton.classList.add('active');
                    actionButton.onclick = this.onActionButtonClick;
                    if (hasPid) {
                        command = ControlCenterCommand.KILL_SERVER;
                        actionButton.title = 'Kill server';
                        actionButton.appendChild(SvgImage.create(SvgImage.Icon.CANCEL));
                    } else {
                        command = ControlCenterCommand.START_SERVER;
                        actionButton.title = 'Start server';
                        actionButton.appendChild(SvgImage.create(SvgImage.Icon.REFRESH));
                    }
                    actionButton.setAttribute(Attribute.COMMAND, command);
                } else {
                    const timestamp = device['last.update.timestamp'];
                    if (timestamp) {
                        const date = new Date(timestamp);
                        actionButton.title = `Last update on ${date.toLocaleDateString()} at ${date.toLocaleTimeString()}`;
                    } else {
                        actionButton.title = `Not active`;
                    }
                    actionButton.appendChild(SvgImage.create(SvgImage.Icon.OFFLINE));
                }
                const span = document.createElement('span');
                span.innerText = value;
                actionButton.prepend(label);
                actionButton.appendChild(span);
                td.appendChild(actionButton);
            } else if (fieldName === 'interfaces') {
                const proxyInterfaceUrl = DeviceTracker.createUrl(this.params, device.udid).toString();
                const proxyInterfaceName = 'proxy';
                const localStorageKey = DeviceTracker.getLocalStorageKey(fullName);
                const lastSelected = localStorage && localStorage.getItem(localStorageKey);
                const selectElement = document.createElement('select');
                selectElement.setAttribute('aria-label', 'Connection method');
                td.classList.add('device-connection-card');
                selectElement.setAttribute(Attribute.UDID, device.udid);
                selectElement.setAttribute(Attribute.FULL_NAME, fullName);
                selectElement.setAttribute(
                    'name',
                    encodeURIComponent(`${DeviceTracker.AttributePrefixInterfaceSelectFor}${fullName}`),
                );
                /// #if SCRCPY_LISTENS_ON_ALL_INTERFACES
                (authenticationEnabled ? [] : device.interfaces).forEach((value) => {
                    const params = {
                        ...this.params,
                        secure: false,
                        hostname: value.ipv4,
                        port: SERVER_PORT,
                    };
                    const url = DeviceTracker.createUrl(params).toString();
                    const optionElement = DeviceTracker.createInterfaceOption(value.name, url);
                    optionElement.innerText = `${value.name}: ${value.ipv4}`;
                    selectElement.appendChild(optionElement);
                    if (lastSelected) {
                        if (lastSelected === value.name || !selectedInterfaceName) {
                            optionElement.selected = true;
                            selectedInterfaceUrl = url;
                            selectedInterfaceName = value.name;
                        }
                    } else if (device['wifi.interface'] === value.name) {
                        optionElement.selected = true;
                    }
                });
                /// #else
                selectedInterfaceUrl = proxyInterfaceUrl;
                selectedInterfaceName = proxyInterfaceName;
                // Keep the proxy selector visible even when direct connections are disabled.
                /// #endif
                if (isActive) {
                    const adbProxyOption = DeviceTracker.createInterfaceOption(proxyInterfaceName, proxyInterfaceUrl);
                    if (lastSelected === proxyInterfaceName || !selectedInterfaceName) {
                        adbProxyOption.selected = true;
                        selectedInterfaceUrl = proxyInterfaceUrl;
                        selectedInterfaceName = proxyInterfaceName;
                    }
                    selectElement.appendChild(adbProxyOption);
                    const actionButton = document.createElement('button');
                    actionButton.className = 'action-button update-interfaces-button active';
                    actionButton.title = `Update information`;
                    actionButton.appendChild(SvgImage.create(SvgImage.Icon.REFRESH));
                    actionButton.setAttribute(Attribute.UDID, device.udid);
                    actionButton.setAttribute(Attribute.COMMAND, ControlCenterCommand.UPDATE_INTERFACES);
                    actionButton.onclick = this.onActionButtonClick;
                    td.appendChild(actionButton);
                }
                selectElement.onchange = this.onInterfaceSelected;
                td.appendChild(selectElement);
            } else {
                td.innerText = value;
            }
        });

        if (DeviceTracker.CREATE_DIRECT_LINKS) {
            const name = `${DeviceTracker.AttributePrefixPlayerFor}${fullName}`;
            StreamClientScrcpy.getPlayers().forEach((playerClass) => {
                const { playerCodeName, playerFullName } = playerClass;
                const playerTd = document.createElement('div');
                playerTd.classList.add(blockClass);
                playerTd.setAttribute('name', encodeURIComponent(name));
                playerTd.setAttribute(DeviceTracker.AttributePlayerFullName, encodeURIComponent(playerFullName));
                playerTd.setAttribute(DeviceTracker.AttributePlayerCodeName, encodeURIComponent(playerCodeName));
                services.appendChild(playerTd);
            });
        }

        this.addDeviceSettings(
            row,
            services,
            `${device['ro.product.manufacturer']} ${device['ro.product.model']}`.trim(),
            fullName,
        );
        const card = row.querySelector<HTMLElement>('.device');
        if (card && isActive && selectedInterfaceUrl) {
            card.classList.add('stream-launchable');
            const preferredPlayer = StreamClientScrcpy.getPreferredPlayerName(device.udid);
            const player =
                StreamClientScrcpy.getPlayers().find((item) => item.playerFullName === preferredPlayer) ||
                StreamClientScrcpy.getPlayers()[0];
            if (player) {
                const streamLink = document.createElement('a');
                streamLink.className = 'device-stream-link';
                streamLink.href = this.getStreamHref(device.udid, player.playerCodeName, selectedInterfaceUrl);
                streamLink.setAttribute(
                    'aria-label',
                    `Open stream for ${device['ro.product.manufacturer']} ${device['ro.product.model']}`.trim(),
                );
                const header = card.querySelector('.device-header');
                if (header) {
                    const openHint = document.createElement('span');
                    openHint.className = 'device-open-hint';
                    openHint.title = 'Open stream';
                    openHint.setAttribute('aria-hidden', 'true');
                    const openLabel = document.createElement('span');
                    openLabel.textContent = 'Открыть экран';
                    openHint.append(openLabel, SvgImage.create(SvgImage.Icon.CHEVRON_RIGHT));
                    header.appendChild(openHint);
                }
                streamLink.addEventListener('click', () => {
                    this.refreshStreamLink(card, device.udid);
                });
                card.prepend(streamLink);
            }
        }
        tbody.appendChild(row);
        if (DeviceTracker.CREATE_DIRECT_LINKS && isActive && selectedInterfaceUrl) {
            this.updateLink({
                url: selectedInterfaceUrl,
                name: selectedInterfaceName,
                fullName,
                udid: device.udid,
                store: false,
            });
        }
    }

    protected getChannelCode(): string {
        return ChannelCode.GTRC;
    }

    public destroy(): void {
        this.rejectPendingConnections();
        super.destroy();
        DeviceTracker.instancesByUrl.delete(this.url.toString());
        if (!DeviceTracker.instancesByUrl.size) {
            const holder = document.getElementById(BaseDeviceTracker.HOLDER_ELEMENT_ID);
            if (holder && holder.parentElement) {
                holder.parentElement.removeChild(holder);
            }
        }
    }
}
