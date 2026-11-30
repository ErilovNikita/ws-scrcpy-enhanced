import { BaseDeviceDescriptor } from '../../types/BaseDeviceDescriptor';

export function addDeviceAccessAvatars(row: ParentNode, users: BaseDeviceDescriptor['accessUsers']): void {
    if (!users?.length) return;
    const settings = row.querySelector('.device-settings-row');
    if (!settings) return;
    const group = document.createElement('div');
    group.className = 'device-access-users';
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', 'Пользователи с доступом к устройству');
    const visible = users.slice(0, 5);
    visible.forEach((user) => {
        const avatar = document.createElement('span');
        avatar.className = 'device-access-avatar';
        avatar.title = user.name;
        avatar.tabIndex = 0;
        avatar.setAttribute('role', 'img');
        avatar.setAttribute('aria-label', user.name);
        avatar.textContent = user.name
            .trim()
            .split(/\s+/)
            .slice(0, 2)
            .map((word) => word.charAt(0))
            .join('')
            .toLocaleUpperCase();
        if (user.picture) {
            try {
                const url = new URL(user.picture, location.origin);
                if (url.protocol === 'https:' || (url.protocol === 'http:' && location.protocol === 'http:')) {
                    const image = document.createElement('img');
                    image.src = url.toString();
                    image.alt = '';
                    image.referrerPolicy = 'no-referrer';
                    image.onerror = () => image.remove();
                    avatar.appendChild(image);
                }
            } catch {
                /* Keep initials for invalid profile images. */
            }
        }
        group.appendChild(avatar);
    });
    if (users.length > visible.length) {
        const rest = document.createElement('span');
        rest.className = 'device-access-avatar device-access-more';
        rest.textContent = `+${users.length - visible.length}`;
        rest.title = users
            .slice(visible.length)
            .map((user) => user.name)
            .join(', ');
        rest.tabIndex = 0;
        rest.setAttribute('aria-label', `Также имеют доступ: ${rest.title}`);
        group.appendChild(rest);
    }
    const state = row.querySelector('.device-state');
    (state || settings).before(group);
}
