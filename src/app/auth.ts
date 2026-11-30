export let authenticationEnabled = false;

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
    const bar = document.createElement('div');
    bar.style.cssText =
        'position:fixed;right:12px;top:8px;z-index:10000;background:#222;color:white;padding:8px;border-radius:6px;display:flex;gap:12px;align-items:center';
    const name = document.createElement('span');
    name.textContent = `${state.user.name} · ${state.user.admin ? 'Администратор' : 'Пользователь'}`;
    bar.appendChild(name);
    if (state.user.admin) {
        const link = document.createElement('a');
        link.href = '/auth/admin';
        link.textContent = 'Доступ к устройствам';
        link.style.color = '#8cf';
        bar.appendChild(link);
    }
    const logout = document.createElement('button');
    logout.textContent = 'Выйти';
    logout.onclick = async () => {
        await fetch('/auth/logout', { method: 'POST' });
        location.assign('/auth/login');
    };
    bar.appendChild(logout);
    document.body.appendChild(bar);
}
