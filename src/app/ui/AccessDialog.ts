import '../../style/access-dialog.css';

type Device = { udid: string; name: string; type: string; state: string; entityIds?: string[] };
type Profile = { name: string; picture?: string; email?: string; admin?: boolean };
type Grants = Record<string, string[]>;

function createAvatar(name: string, picture?: string): HTMLElement {
    const avatar = document.createElement('span');
    avatar.className = 'access-user-avatar';
    avatar.setAttribute('aria-hidden', 'true');
    avatar.textContent = name
        .trim()
        .split(/\s+/)
        .slice(0, 2)
        .map((part) => part.charAt(0))
        .join('')
        .toLocaleUpperCase();
    if (picture) {
        try {
            const url = new URL(picture, location.origin);
            if (url.protocol === 'https:' || (url.protocol === 'http:' && location.protocol === 'http:')) {
                const image = document.createElement('img');
                image.src = url.toString();
                image.alt = '';
                image.referrerPolicy = 'no-referrer';
                image.onerror = () => image.remove();
                avatar.appendChild(image);
            }
        } catch {
            /* Keep initials for invalid avatar URLs. */
        }
    }
    return avatar;
}

export function openAccessDialog(homeAssistant = false): void {
    const existing = document.querySelector<HTMLDialogElement>('.access-dialog');
    if (existing) {
        existing.focus();
        return;
    }
    const previousFocus = document.activeElement as HTMLElement | null;
    const dialog = document.createElement('dialog');
    dialog.className = 'access-dialog';
    dialog.setAttribute('aria-labelledby', 'access-title');
    dialog.innerHTML = ACCESS_FORM;
    const integrationTip = document.createElement('aside');
    integrationTip.className = 'integration-tip';
    integrationTip.setAttribute('role', 'status');
    integrationTip.setAttribute('aria-live', 'polite');
    const tipIcon = document.createElement('span');
    tipIcon.className = 'integration-tip-icon';
    tipIcon.setAttribute('aria-hidden', 'true');
    tipIcon.innerHTML =
        '<svg viewBox="0 0 24 24"><path d="M9 18h6M10 21h4M8.1 14.5a6 6 0 1 1 7.8 0c-.9.7-1.4 1.4-1.4 2.5h-5c0-1.1-.5-1.8-1.4-2.5Z"/></svg>';
    const tipContent = document.createElement('div');
    tipContent.className = 'integration-tip-content';
    const tipTitle = document.createElement('strong');
    tipTitle.className = 'integration-tip-title';
    const tipText = document.createElement('p');
    tipText.className = 'integration-tip-message';
    const tipFacts = document.createElement('div');
    tipFacts.className = 'integration-tip-facts';
    tipContent.append(tipTitle, tipText, tipFacts);
    integrationTip.append(tipIcon, tipContent);
    const updateIntegrationTip = (message: string, state = 'pending', count?: number): void => {
        tipTitle.textContent =
            state === 'connected'
                ? 'Интеграция активна'
                : state === 'error'
                ? 'Нужна проверка подключения'
                : 'Подключаемся к Home Assistant';
        tipText.textContent = message;
        integrationTip.dataset.state = state;
        tipFacts.replaceChildren();
        if (state === 'connected') {
            for (const [label, value] of [['Получено устройств', `${count ?? 0} шт.`]]) {
                const fact = document.createElement('div');
                const caption = document.createElement('span');
                caption.textContent = label;
                const detail = document.createElement('strong');
                detail.textContent = value;
                fact.append(caption, detail);
                tipFacts.appendChild(fact);
            }
        }
        tipFacts.hidden = state !== 'connected';
    };
    if (homeAssistant) {
        dialog.querySelector('.description')!.after(integrationTip);
        dialog.querySelector('h2')!.textContent = 'Home Assistant';
        dialog.querySelector('.description')!.textContent =
            'Сопоставьте пользователей приложения с устройствами Home Assistant.';
        dialog.querySelector('.device-heading label')!.textContent = 'Устройства Home Assistant';
        dialog.querySelector('#access-devices-help')!.textContent =
            'Выберите одно устройство. Каждое устройство можно связать только с одним пользователем.';
        dialog.querySelector('.note span')!.textContent =
            'Соответствия сохраняются в приложении и не изменяют права доступа в Home Assistant.';
    }
    const saveLabel = homeAssistant ? 'Сохранить соответствия' : 'Сохранить доступ';
    const mappingsUrl = homeAssistant ? '/api/home-assistant/mappings' : '/auth/permissions';
    dialog.querySelector('#access-save')!.textContent = saveLabel;
    const get = <T extends HTMLElement>(id: string): T =>
        dialog.querySelector<T>(`#${id.startsWith('access-') ? id : `access-${id}`}`)!;
    const form = get<HTMLFormElement>('access-form');
    const fields = get<HTMLFieldSetElement>('fields');
    const mappingTable = document.createElement('div');
    mappingTable.className = 'ha-mapping-table';
    if (homeAssistant) {
        dialog.classList.add('ha-table-dialog');
        fields.querySelectorAll<HTMLElement>(':scope > .field').forEach((field) => (field.hidden = true));
        fields.appendChild(mappingTable);
    }
    const users = get<HTMLDetailsElement>('users');
    const userSearch = get<HTMLInputElement>('user-search');
    const userOptions = get<HTMLElement>('user-options');
    const userSummary = get<HTMLElement>('user-summary');
    let knownUsers = new Map<string, string>();
    let selectedUser = '';
    let profiles: Record<string, Profile> = {};
    const picker = get<HTMLDetailsElement>('devices');
    const search = get<HTMLInputElement>('device-search');
    const options = get<HTMLElement>('device-options');
    const summary = get<HTMLElement>('device-summary');
    const status = get<HTMLElement>('status');
    const save = get<HTMLButtonElement>('save');
    const retry = get<HTMLButtonElement>('retry');
    const discard = dialog.querySelector<HTMLButtonElement>('.cancel')!;
    const closeButton = dialog.querySelector<HTMLButtonElement>('.close')!;
    const abort = new AbortController();
    let grants: Grants = {};
    let available: Device[] = [];
    let selected = new Set<string>();
    let dirty = false;
    let loading = true;
    let saving = false;
    const showStatus = (text: string, kind = ''): void => {
        status.textContent = text;
        status.className = `status ${kind}`;
        status.hidden = !text;
    };
    const update = (): void => {
        if (homeAssistant) {
            const assigned = Object.values(grants).reduce<string[]>((all, ids) => all.concat(ids), []);
            const invalid =
                Object.values(grants).some((ids) => ids.length > 1) || new Set(assigned).size !== assigned.length;
            save.disabled = loading || saving || !dirty || invalid;
            return;
        }
        get('count').textContent = `Устройств: ${selected.size}`;
        const deviceText = get('device-summary-text');
        if (homeAssistant && selected.size) {
            const id = Array.from(selected)[0];
            const device = available.find((item) => item.udid === id);
            const identity = document.createElement('span');
            identity.className = 'selected-user-identity';
            const name = document.createElement('strong');
            name.textContent = device?.name || id;
            const detail = document.createElement('small');
            detail.textContent =
                device?.entityIds?.join(', ') || (device ? 'Entity ID недоступен' : 'Сейчас недоступно');
            identity.append(name, detail);
            deviceText.replaceChildren(identity);
        } else {
            deviceText.textContent = selected.size
                ? `Выбрано устройств: ${selected.size}`
                : homeAssistant
                ? 'Выбрать устройство'
                : 'Выбрать устройства';
        }
        const invalidMapping =
            homeAssistant &&
            (selected.size > 1 ||
                Array.from(selected).some((deviceId) =>
                    Object.entries(grants).some(([userId, ids]) => userId !== selectedUser && ids.includes(deviceId)),
                ));
        save.disabled = loading || saving || !selectedUser || invalidMapping;
    };
    const render = (): void => {
        options.replaceChildren();
        const known = new Map(available.map((device) => [device.udid, device]));
        selected.forEach((id) => {
            if (!known.has(id)) known.set(id, { udid: id, name: id, state: 'unavailable', type: '' });
        });
        const query = search.value.trim().toLocaleLowerCase('ru');
        for (const device of known.values()) {
            if (
                !`${device.name} ${device.udid} ${device.entityIds?.join(' ') || ''}`
                    .toLocaleLowerCase('ru')
                    .includes(query)
            )
                continue;
            const row = document.createElement('label');
            row.className = 'device-option';
            const checkbox = document.createElement('input');
            checkbox.type = homeAssistant ? 'radio' : 'checkbox';
            if (homeAssistant) checkbox.name = 'ha-device';
            const owner = homeAssistant
                ? Object.entries(grants).find(([id, ids]) => id !== selectedUser && ids.includes(device.udid))?.[0]
                : undefined;
            checkbox.disabled = !!owner;
            checkbox.checked = selected.has(device.udid);
            checkbox.onchange = () => {
                if (homeAssistant) selected.clear();
                if (checkbox.checked) selected.add(device.udid);
                else selected.delete(device.udid);
                dirty = true;
                showStatus('');
                update();
                if (homeAssistant) render();
            };
            const text = document.createElement('span');
            const name = document.createElement('strong');
            name.textContent = device.name || device.udid;
            const detail = document.createElement('small');
            detail.textContent = [
                homeAssistant ? device.entityIds?.join(', ') || 'Entity ID недоступен' : device.udid,
                owner ? `Связано с пользователем: ${knownUsers.get(owner) || owner}` : '',
                device.type === 'android' ? 'Android' : device.type === 'ios' ? 'iOS' : '',
                device.state === 'unavailable'
                    ? 'Сейчас недоступно'
                    : device.state === 'offline'
                    ? 'Не в сети'
                    : device.state === 'unauthorized'
                    ? 'Нужна авторизация на устройстве'
                    : '',
            ]
                .filter(Boolean)
                .join(' · ');
            text.append(name, detail);
            row.append(checkbox, text);
            options.appendChild(row);
        }
        if (homeAssistant) {
            const clear = document.createElement('button');
            clear.type = 'button';
            clear.className = 'retry';
            clear.textContent = 'Убрать связь с устройством';
            clear.disabled = !selected.size;
            clear.onclick = () => {
                selected.clear();
                dirty = true;
                showStatus('');
                render();
                update();
            };
            options.appendChild(clear);
        }
        if (!options.childElementCount) {
            const empty = document.createElement('p');
            empty.className = 'empty';
            empty.textContent = query ? 'Устройства не найдены.' : 'На сервере пока нет устройств.';
            options.appendChild(empty);
        }
    };
    const renderUsers = (): void => {
        userOptions.replaceChildren();
        const query = userSearch.value.trim().toLocaleLowerCase('ru');
        for (const [id, name] of knownUsers) {
            if (!`${name} ${id}`.toLocaleLowerCase('ru').includes(query)) continue;
            const row = document.createElement('button');
            row.type = 'button';
            row.className = 'picker-user';
            row.setAttribute('aria-pressed', String(id === selectedUser));
            const text = document.createElement('span');
            const title = document.createElement('strong');
            title.textContent = name;
            const detail = document.createElement('small');
            const profile = profiles[id];
            detail.textContent =
                profile?.admin === true
                    ? 'Администратор'
                    : profile?.admin === false
                    ? 'Пользователь'
                    : 'Роль неизвестна — нужен повторный вход';
            const avatar = createAvatar(profile?.name || name, profile?.picture);
            row.appendChild(avatar);
            text.append(title, detail);
            row.appendChild(text);
            row.onclick = () => {
                if (dirty && !window.confirm('Сменить пользователя без сохранения изменений?')) return;
                selectedUser = id;
                users.open = false;
                showUser();
                userSummary.focus();
            };
            userOptions.appendChild(row);
        }
        if (!userOptions.childElementCount) {
            const empty = document.createElement('p');
            empty.className = 'empty';
            empty.textContent = query ? 'Пользователи не найдены.' : 'Пользователи ещё не входили в приложение.';
            userOptions.appendChild(empty);
        }
    };
    const showUser = (): void => {
        const id = selectedUser;
        const selectedProfile = profiles[id];
        const userText = get('user-summary-text');
        userText.replaceChildren();
        if (id) {
            const identity = document.createElement('span');
            identity.className = 'selected-user-identity';
            const name = document.createElement('strong');
            name.textContent = selectedProfile?.name || knownUsers.get(id) || id;
            const role = document.createElement('small');
            role.textContent =
                selectedProfile?.admin === true
                    ? 'Администратор'
                    : selectedProfile?.admin === false
                    ? 'Пользователь'
                    : 'Роль неизвестна — нужен повторный вход';
            identity.append(name, role);
            userText.append(createAvatar(name.textContent, selectedProfile?.picture), identity);
        } else userText.textContent = 'Выбрать пользователя';
        renderUsers();
        selected = new Set(Object.prototype.hasOwnProperty.call(grants, id) ? grants[id] : []);
        search.value = '';
        dirty = false;
        render();
        showStatus('');
        update();
    };
    const renderMappingTable = (): void => {
        mappingTable.replaceChildren();
        const table = document.createElement('table');
        const head = document.createElement('thead');
        head.innerHTML = '<tr><th scope="col">Пользователь</th><th scope="col">Устройство Home Assistant</th></tr>';
        const body = document.createElement('tbody');
        for (const [userId, userName] of knownUsers) {
            const row = document.createElement('tr');
            const userCell = document.createElement('th');
            userCell.scope = 'row';
            const person = document.createElement('div');
            person.className = 'ha-mapping-user';
            const identityText = document.createElement('span');
            identityText.className = 'selected-user-identity';
            const name = document.createElement('strong');
            name.textContent = userName;
            const role = document.createElement('small');
            role.textContent =
                profiles[userId]?.admin === true
                    ? 'Администратор'
                    : profiles[userId]?.admin === false
                    ? 'Пользователь'
                    : 'Роль неизвестна — нужен повторный вход';
            identityText.append(name, role);
            person.append(createAvatar(userName, profiles[userId]?.picture), identityText);
            userCell.appendChild(person);
            const deviceCell = document.createElement('td');
            const dropdown = document.createElement('details');
            dropdown.className = 'device-picker';
            const trigger = document.createElement('summary');
            trigger.setAttribute('aria-label', `Устройство для ${userName}`);
            const selectedIds = Object.prototype.hasOwnProperty.call(grants, userId) ? grants[userId] : [];
            const current = available.find((device) => selectedIds.includes(device.udid));
            const identity = document.createElement('span');
            identity.className = 'selected-user-identity';
            if (selectedIds.length) {
                const title = document.createElement('strong');
                title.textContent = current?.name || 'Устройство недоступно';
                const detail = document.createElement('small');
                detail.textContent = current?.entityIds?.join(', ') || 'Выберите другое устройство или удалите связь';
                identity.append(title, detail);
            } else {
                identity.textContent = 'Выбрать устройство';
                identity.classList.add('ha-device-placeholder');
            }
            trigger.appendChild(identity);
            trigger.insertAdjacentHTML(
                'beforeend',
                '<svg class="picker-chevron" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>',
            );
            const content = document.createElement('div');
            content.className = 'picker-content ha-device-menu';
            const filter = document.createElement('input');
            filter.type = 'search';
            filter.placeholder = 'Найти устройство…';
            filter.setAttribute('aria-label', `Поиск устройства для ${userName}`);
            const list = document.createElement('div');
            list.className = 'device-options';
            const choose = (ids: string[]): void => {
                grants = { ...grants, [userId]: ids };
                dirty = true;
                showStatus('');
                renderMappingTable();
                update();
                mappingTable
                    .querySelectorAll<HTMLElement>('tbody summary')
                    [Array.from(knownUsers.keys()).indexOf(userId)]?.focus();
            };
            const renderOptions = (): void => {
                list.replaceChildren();
                const query = filter.value.trim().toLocaleLowerCase('ru');
                for (const device of available) {
                    if (!`${device.name} ${device.entityIds?.join(' ') || ''}`.toLocaleLowerCase('ru').includes(query))
                        continue;
                    const owner = Object.entries(grants).find(
                        ([id, ids]) => id !== userId && ids.includes(device.udid),
                    )?.[0];
                    const option = document.createElement('button');
                    option.type = 'button';
                    option.className = 'ha-device-option';
                    option.disabled = !!owner;
                    option.setAttribute('aria-pressed', String(selectedIds.includes(device.udid)));
                    const title = document.createElement('strong');
                    title.textContent = device.name;
                    const detail = document.createElement('small');
                    detail.textContent = owner
                        ? `Связано с: ${knownUsers.get(owner) || owner}`
                        : device.entityIds?.join(', ') || 'Entity ID недоступен';
                    const icon = document.createElement('span');
                    icon.className = 'ha-device-icon';
                    icon.setAttribute('aria-hidden', 'true');
                    icon.innerHTML =
                        '<svg viewBox="0 0 24 24"><rect x="6" y="2" width="12" height="20" rx="3"/><path d="M10 18h4"/></svg>';
                    const text = document.createElement('span');
                    text.className = 'ha-device-option-text';
                    text.append(title, detail);
                    const check = document.createElement('span');
                    check.className = 'ha-device-check';
                    check.setAttribute('aria-hidden', 'true');
                    check.textContent = selectedIds.includes(device.udid) ? '✓' : '';
                    option.append(icon, text, check);
                    option.onclick = () => choose([device.udid]);
                    list.appendChild(option);
                }
                if (!list.childElementCount) {
                    const empty = document.createElement('p');
                    empty.className = 'empty';
                    empty.textContent = 'Устройства не найдены.';
                    list.appendChild(empty);
                }
                if (selectedIds.length) {
                    const clear = document.createElement('button');
                    clear.type = 'button';
                    clear.className = 'ha-device-clear';
                    clear.textContent = 'Убрать связь';
                    clear.onclick = () => choose([]);
                    list.appendChild(clear);
                }
            };
            filter.oninput = renderOptions;
            dropdown.addEventListener('toggle', () => {
                if (!dropdown.open) return;
                mappingTable.querySelectorAll<HTMLDetailsElement>('details').forEach((other) => {
                    if (other !== dropdown) other.open = false;
                });
                const rect = trigger.getBoundingClientRect();
                const width = Math.min(Math.max(rect.width, 300), window.innerWidth - 32);
                const left = Math.max(16, Math.min(rect.right - width, window.innerWidth - width - 16));
                const below = window.innerHeight - rect.bottom - 16;
                const above = rect.top - 16;
                const opensUp = below < 250 && above > below;
                const height = Math.min(300, opensUp ? above - 8 : below - 8);
                content.style.width = `${width}px`;
                content.style.left = `${left}px`;
                content.style.maxHeight = `${Math.max(120, height)}px`;
                content.style.top = opensUp ? 'auto' : `${rect.bottom + 6}px`;
                content.style.bottom = opensUp ? `${window.innerHeight - rect.top + 6}px` : 'auto';
                filter.focus();
            });
            dropdown.addEventListener('keydown', (event) => {
                if (event.key === 'Escape' && dropdown.open) {
                    event.preventDefault();
                    event.stopPropagation();
                    dropdown.open = false;
                    trigger.focus();
                }
            });
            renderOptions();
            content.append(filter, list);
            dropdown.append(trigger, content);
            deviceCell.appendChild(dropdown);
            row.append(userCell, deviceCell);
            body.appendChild(row);
        }
        table.append(head, body);
        mappingTable.appendChild(table);
        if (!knownUsers.size) {
            const empty = document.createElement('p');
            empty.className = 'empty';
            empty.textContent = 'Пользователи появятся после первого входа в приложение.';
            mappingTable.appendChild(empty);
        }
    };
    const load = async (): Promise<void> => {
        loading = true;
        fields.disabled = true;
        retry.hidden = true;
        update();
        showStatus('Загружаем настройки…');
        if (homeAssistant) updateIntegrationTip('Проверяем подключение к Home Assistant…');
        try {
            const responses = await Promise.all(
                [mappingsUrl, homeAssistant ? '/api/home-assistant/devices' : '/auth/devices'].map((url) =>
                    fetch(url, { signal: abort.signal }),
                ),
            );
            if (responses.some((response) => response.status === 401 || response.status === 403 || response.redirected))
                throw Error('Сессия завершена или недостаточно прав. Войдите снова.');
            if (responses.some((response) => !response.ok))
                throw Error('Не удалось загрузить настройки. Попробуйте ещё раз.');
            const [permissions, devices] = await Promise.all(responses.map((response) => response.json()));
            if (!dialog.isConnected) return;
            grants = permissions.grants;
            profiles = permissions.profiles || {};
            available = devices.devices;
            if (homeAssistant)
                updateIntegrationTip(
                    'Соединение с Home Assistant установлено. Можно настроить связи пользователей с устройствами.',
                    'connected',
                    available.length,
                );
            const known = new Map<string, string>(Object.keys(grants).map((id) => [id, id]));
            Object.entries(permissions.users as Record<string, string>).forEach(([id, name]) => known.set(id, name));
            Object.entries(profiles).forEach(([id, profile]) => known.set(id, profile.name));
            knownUsers = new Map(Array.from(known).sort((a, b) => a[1].localeCompare(b[1], 'ru')));
            fields.disabled = false;
            if (homeAssistant) {
                dirty = false;
                renderMappingTable();
                showStatus('');
            } else showUser();
        } catch (error) {
            if (abort.signal.aborted) return;
            if (homeAssistant)
                updateIntegrationTip('Не удалось проверить интеграцию. Повторите загрузку настроек.', 'error');
            showStatus(error instanceof Error ? error.message : 'Не удалось загрузить настройки.', 'error');
            retry.hidden = false;
        } finally {
            loading = false;
            update();
        }
    };
    const confirmDiscard = (): boolean => !dirty || window.confirm('Закрыть настройки без сохранения изменений?');
    const close = (): void => {
        if (!saving && confirmDiscard()) dialog.close();
    };
    closeButton.onclick = close;
    discard.onclick = close;
    dialog.addEventListener('cancel', (event) => {
        event.preventDefault();
        close();
    });
    dialog.addEventListener('click', (event) => {
        const rect = dialog.getBoundingClientRect();
        if (
            event.target === dialog &&
            (event.clientX < rect.left ||
                event.clientX > rect.right ||
                event.clientY < rect.top ||
                event.clientY > rect.bottom)
        )
            close();
        if (event.target instanceof Node) {
            const target = event.target;
            mappingTable.querySelectorAll<HTMLDetailsElement>('details').forEach((dropdown) => {
                if (!dropdown.contains(target)) dropdown.open = false;
            });
            if (!picker.contains(event.target)) picker.open = false;
            if (!users.contains(event.target)) users.open = false;
        }
    });
    for (const [dropdown, trigger] of [
        [picker, summary],
        [users, userSummary],
    ] as const) {
        dropdown.addEventListener('keydown', (event) => {
            if (event.key === 'Escape' && dropdown.open) {
                event.preventDefault();
                event.stopPropagation();
                dropdown.open = false;
                trigger.focus();
            }
        });
        dropdown.addEventListener('toggle', () => {
            if (dropdown.open) {
                (dropdown === users ? picker : users).open = false;
            }
        });
    }
    search.oninput = render;
    userSearch.oninput = renderUsers;
    retry.onclick = () => {
        void load();
    };
    form.onsubmit = async (event): Promise<void> => {
        event.preventDefault();
        if (loading || saving || !form.reportValidity()) return;
        const id = selectedUser;
        if (!homeAssistant && !id) {
            userSummary.focus();
            return;
        }
        const next = homeAssistant ? { ...grants } : { ...grants, [id]: Array.from(selected) };
        saving = true;
        fields.disabled = true;
        closeButton.disabled = true;
        discard.disabled = true;
        form.setAttribute('aria-busy', 'true');
        update();
        save.textContent = 'Сохраняем…';
        try {
            const response = await fetch(mappingsUrl, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ grants: next }),
            });
            if (response.status === 401 || response.status === 403 || response.redirected)
                throw Error('Сессия завершена или недостаточно прав. Войдите снова.');
            if (!response.ok)
                throw Error(
                    homeAssistant
                        ? 'Не удалось сохранить: допустимо одно устройство на пользователя, без повторных привязок.'
                        : 'Не удалось сохранить доступ. Попробуйте ещё раз.',
                );
            grants = next;
            dirty = false;
            if (homeAssistant) renderMappingTable();
            else render();
            showStatus(
                homeAssistant
                    ? 'Соответствия сохранены.'
                    : 'Доступ сохранён. Пользователям нужно обновить страницу устройств.',
                'success',
            );
        } catch (error) {
            showStatus(error instanceof Error ? error.message : 'Не удалось сохранить доступ.', 'error');
        } finally {
            saving = false;
            fields.disabled = false;
            closeButton.disabled = false;
            discard.disabled = false;
            form.removeAttribute('aria-busy');
            save.textContent = saveLabel;
            update();
        }
    };
    const closeDeviceMenus = (): void => {
        mappingTable
            .querySelectorAll<HTMLDetailsElement>('details[open]')
            .forEach((dropdown) => (dropdown.open = false));
    };
    const closeOnScroll = (event: Event): void => {
        if (!(event.target instanceof Element) || !event.target.closest('.ha-device-menu')) closeDeviceMenus();
    };
    dialog.addEventListener('scroll', closeOnScroll, true);
    window.addEventListener('resize', closeDeviceMenus);
    const beforeUnload = (event: BeforeUnloadEvent): void => {
        if (dirty || saving) {
            event.preventDefault();
            event.returnValue = '';
        }
    };
    window.addEventListener('beforeunload', beforeUnload);
    dialog.addEventListener('close', () => {
        abort.abort();
        window.removeEventListener('resize', closeDeviceMenus);
        window.removeEventListener('beforeunload', beforeUnload);
        dialog.remove();
        if (previousFocus?.isConnected) previousFocus.focus();
    });
    document.body.appendChild(dialog);
    dialog.showModal();
    closeButton.focus();
    void load();
}

const ACCESS_FORM = `
<div class="heading"><span class="symbol" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M12 3 4 6v6c0 5 8 9 8 9s8-4 8-9V6z"/><path d="m8.5 12 2.5 2.5 4.5-5"/></svg></span><button class="close" type="button" aria-label="Закрыть настройки">×</button></div>
<h2 id="access-title">Доступ к устройствам</h2>
<p class="description">Выберите пользователя и укажите устройства, с которыми он сможет работать.</p>
<form id="access-form">
<fieldset id="access-fields" disabled>
<div class="field"><span class="label" id="access-users-label">Пользователь</span><details id="access-users" class="device-picker" aria-labelledby="access-users-label"><summary id="access-user-summary"><span id="access-user-summary-text">Выбрать пользователя</span><svg class="picker-chevron" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg></summary><div class="picker-content"><input id="access-user-search" type="search" placeholder="Найти пользователя…" aria-label="Поиск пользователей" autocomplete="off"><div id="access-user-options" class="device-options"></div></div></details></div>
<div class="field"><div class="device-heading"><label for="access-devices">Разрешённые устройства</label><span class="count" id="access-count">Устройств: 0</span></div><details id="access-devices" class="device-picker"><summary id="access-device-summary"><span id="access-device-summary-text">Выбрать устройства</span><svg class="picker-chevron" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg></summary><div class="picker-content"><input id="access-device-search" type="search" placeholder="Найти устройство…" aria-label="Поиск устройств" autocomplete="off"><div id="access-device-options" class="device-options"></div></div></details><p class="hint" id="access-devices-help">Отметьте устройства, доступные пользователю. Если ничего не выбрано, доступ закрыт.</p></div>
</fieldset>
<div class="note"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7h.01"/></svg><span>Ограничения действуют для пользователей. Администраторы имеют доступ ко всем устройствам.</span></div>
<p id="access-status" class="status" role="status" aria-live="polite">Загружаем настройки…</p><button id="access-retry" class="retry" type="button" hidden>Повторить загрузку</button>
<div class="footer"><button class="cancel" type="button">Отмена</button><button id="access-save" class="primary" type="submit" disabled>Сохранить доступ</button></div>
</form>
`;
