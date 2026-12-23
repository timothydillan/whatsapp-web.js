'use strict';

exports.ExposeAuthStore = () => {
    window.AuthStore = {};
    // Logged-out sessions are now served from /login/, a separate bundle without
    // WAWebSocketModel. BackendEventBus is present on both pages, so the socket
    // state is read from it whenever the model is missing. The route is checked
    // first because requiring an absent module makes WhatsApp log an error.
    // See: https://github.com/wwebjs/whatsapp-web.js/issues/201988
    const onLoginPage = window.location.pathname.startsWith('/login');
    window.AuthStore.AppState = onLoginPage ? null : (window.require('WAWebSocketModel')?.Socket ?? null);
    window.AuthStore.EventBus = window.require('WAWebBackendEventBus')?.BackendEventBus ?? null;
    window.AuthStore.getState = () =>
        window.AuthStore.AppState?.state ?? window.AuthStore.EventBus?.socketState ?? null;
    window.AuthStore.Cmd = window.require('WAWebCmd').Cmd;
    window.AuthStore.Conn = window.require('WAWebConnModel').Conn;
    window.AuthStore.OfflineMessageHandler = window.require('WAWebOfflineHandler').OfflineMessageHandler;
    window.AuthStore.PairingCodeLinkUtils = window.require('WAWebAltDeviceLinkingApi');
    window.AuthStore.Base64Tools = window.require('WABase64');
    window.AuthStore.RegistrationUtils = {
        ...window.require('WAWebCompanionRegClientUtils'),
        ...window.require('WAWebAdvSignatureApi'),
        ...window.require('WAWebUserPrefsInfoStore'),
        ...window.require('WAWebSignalStoreApi'),
    };
};