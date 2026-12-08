import { openAccessDialog } from './ui/AccessDialog';
import '../style/user-menu.css';

export let authenticationEnabled = false;
type User = { sub: string; name: string; admin: boolean; picture?: string; email?: string };
let currentUser: User | undefined;

export async function initializeAuth(): Promise<void> {
    const response = await fetch('/auth/me');
    if (!response.ok) throw Error('Unable to load authentication settings');
    const state = await response.json();
    authenticationEnabled = state.enabled;
    if (!state.enabled) return;
    if (!state.user) {
        location.assign('/auth/login');
        return;
    }
    currentUser = state.user;
    if (currentUser?.admin && new URLSearchParams(location.search).get('access') === 'devices') {
        openAccessDialog();
    }
}

export function mountUserMenu(container: HTMLElement, addDevice?: () => void): void {
    const user = currentUser;
    if (!user || container.querySelector('.user-menu')) return;
    const menu = document.createElement('details');
    menu.className = 'user-menu';
    const trigger = document.createElement('summary');
    trigger.className = 'user-card';
    trigger.setAttribute('aria-label', `Меню пользователя ${user.name}`);
    const avatar = document.createElement('span');
    avatar.className = 'user-avatar';
    avatar.setAttribute('aria-hidden', 'true');
    avatar.textContent = user.name
        .trim()
        .split(/\s+/)
        .slice(0, 2)
        .map((part) => part.charAt(0))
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
            /* Keep initials when the profile picture URL is invalid. */
        }
    }
    const identity = document.createElement('span');
    identity.className = 'user-identity';
    const name = document.createElement('span');
    name.className = 'user-name';
    name.textContent = user.name;
    const role = document.createElement('span');
    role.className = 'user-role';
    role.textContent = user.admin ? 'Администратор' : 'Пользователь';
    identity.appendChild(name);
    const chevron = document.createElement('span');
    chevron.className = 'user-chevron';
    chevron.setAttribute('aria-hidden', 'true');
    chevron.innerHTML =
        '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>';
    trigger.append(avatar, identity, chevron);
    const dropdown = document.createElement('div');
    dropdown.className = 'user-dropdown';
    const profile = document.createElement('div');
    profile.className = 'user-menu-profile';
    const profileAvatar = avatar.cloneNode(true) as HTMLElement;
    profileAvatar.classList.add('user-profile-avatar');
    const profileName = document.createElement('span');
    profileName.className = 'user-profile-name';
    profileName.textContent = user.name;
    profile.append(profileAvatar, profileName, role);
    const email = document.createElement('span');
    email.className = 'user-email';
    email.textContent = user.email || 'Почта не указана';
    profile.appendChild(email);
    dropdown.appendChild(profile);
    if (user.admin) {
        if (addDevice) {
            const add = document.createElement('button');
            add.type = 'button';
            add.className = 'user-menu-item';
            add.innerHTML = '<span aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14M5 12h14"/></svg></span><span>Добавить устройство</span>';
            add.onclick = () => {
                menu.open = false;
                addDevice();
            };
            dropdown.appendChild(add);
        }
        const settings = document.createElement('button');
        settings.type = 'button';
        settings.className = 'user-menu-item';
        settings.onclick = () => {
            menu.open = false;
            openAccessDialog();
        };
        settings.innerHTML = '<span aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m9 4 1-2h4l1 2 2 1 2 0 2 4-1 2v2l1 2-2 4-2 0-2 1-1 2h-4l-1-2-2-1-2 0-2-4 1-2v-2L3 9l2-4h2z"/><circle cx="12" cy="12" r="3"/></svg></span><span>Настройки доступа</span>';
        dropdown.appendChild(settings);
    }
    if (user.admin) {
        const homeAssistant = document.createElement('button');
        homeAssistant.type = 'button';
        homeAssistant.className = 'user-menu-item';
        homeAssistant.innerHTML = '<span aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m3 10 9-7 9 7v10H3zM9 20v-7h6v7"/></svg></span><span>Home Assistant</span>';
        homeAssistant.onclick = () => {
            menu.open = false;
            openAccessDialog(true);
        };
        const checkHomeAssistant = async (): Promise<void> => {
            try {
                const response = await fetch('/api/home-assistant/status');
                const connected = response.ok && (await response.json()).connected;
                if (connected) {
                    if (!homeAssistant.isConnected)
                        dropdown.insertBefore(homeAssistant, dropdown.querySelector('.user-menu-divider'));
                } else homeAssistant.remove();
            } catch {
                homeAssistant.remove();
            }
        };
        void checkHomeAssistant();
        menu.addEventListener('toggle', () => {
            if (menu.open) void checkHomeAssistant();
        });
    }
    const logout = document.createElement('button');
    logout.type = 'button';
    logout.className = 'user-menu-item user-logout';
    logout.innerHTML = '<span aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M10 4H4v16h6M9 12h12m-4-4 4 4-4 4"/></svg></span><span>Выйти</span>';
    const error = document.createElement('p');
    error.className = 'user-menu-error';
    error.setAttribute('role', 'alert');
    error.hidden = true;
    logout.onclick = async () => {
        logout.disabled = true;
        error.hidden = true;
        try {
            const response = await fetch('/auth/logout', { method: 'POST' });
            if (!response.ok) throw Error('Logout failed');
            location.assign('/auth/login');
        } catch {
            error.textContent = 'Не удалось выйти. Попробуйте ещё раз.';
            error.hidden = false;
            logout.disabled = false;
        }
    };
    const divider = document.createElement('div');
    divider.className = 'user-menu-divider';
    divider.setAttribute('role', 'separator');
    dropdown.append(divider, logout, error);
    menu.append(trigger, dropdown);
    container.appendChild(menu);
    const closeOutside = (event: MouseEvent): void => {
        if (!menu.isConnected) {
            document.removeEventListener('click', closeOutside);
            return;
        }
        if (event.target instanceof Node && !menu.contains(event.target)) menu.open = false;
    };
    document.addEventListener('click', closeOutside);
    menu.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') {
            menu.open = false;
            trigger.focus();
        }
    });
    menu.addEventListener('focusout', (event) => {
        if (event.relatedTarget instanceof Node && !menu.contains(event.relatedTarget)) menu.open = false;
    });
}
