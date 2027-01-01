#import <Foundation/Foundation.h>
#import <Capacitor/Capacitor.h>

// Registers the Swift FlybotsQcaPlugin with the Capacitor bridge (Task 5).
// Every method is a promise; the PAT never crosses any of them.
CAP_PLUGIN(FlybotsQcaPlugin, "FlybotsQca",
    CAP_PLUGIN_METHOD(credentialState, CAPPluginReturnPromise);
    CAP_PLUGIN_METHOD(connect, CAPPluginReturnPromise);
    CAP_PLUGIN_METHOD(disconnect, CAPPluginReturnPromise);
    CAP_PLUGIN_METHOD(catalog, CAPPluginReturnPromise);
    CAP_PLUGIN_METHOD(createBot, CAPPluginReturnPromise);
    CAP_PLUGIN_METHOD(sessions, CAPPluginReturnPromise);
    CAP_PLUGIN_METHOD(session, CAPPluginReturnPromise);
    CAP_PLUGIN_METHOD(history, CAPPluginReturnPromise);
    CAP_PLUGIN_METHOD(sessionModels, CAPPluginReturnPromise);
    CAP_PLUGIN_METHOD(createSession, CAPPluginReturnPromise);
    CAP_PLUGIN_METHOD(updateSessionModel, CAPPluginReturnPromise);
    CAP_PLUGIN_METHOD(send, CAPPluginReturnPromise);
    CAP_PLUGIN_METHOD(pickAttachment, CAPPluginReturnPromise);
    CAP_PLUGIN_METHOD(removeAttachment, CAPPluginReturnPromise);
    CAP_PLUGIN_METHOD(confirm, CAPPluginReturnPromise);
    CAP_PLUGIN_METHOD(cancel, CAPPluginReturnPromise);
    CAP_PLUGIN_METHOD(attach, CAPPluginReturnPromise);
    CAP_PLUGIN_METHOD(detach, CAPPluginReturnPromise);
    CAP_PLUGIN_METHOD(notificationState, CAPPluginReturnPromise);
    CAP_PLUGIN_METHOD(registerNotifications, CAPPluginReturnPromise);
    CAP_PLUGIN_METHOD(unregisterNotifications, CAPPluginReturnPromise);
    CAP_PLUGIN_METHOD(accountState, CAPPluginReturnPromise);
    CAP_PLUGIN_METHOD(accountSignIn, CAPPluginReturnPromise);
    CAP_PLUGIN_METHOD(accountSignOut, CAPPluginReturnPromise);
    CAP_PLUGIN_METHOD(copyText, CAPPluginReturnPromise);
    CAP_PLUGIN_METHOD(a2aBots, CAPPluginReturnPromise);
    CAP_PLUGIN_METHOD(pmLinks, CAPPluginReturnPromise);
    CAP_PLUGIN_METHOD(pmChat, CAPPluginReturnPromise);
    CAP_PLUGIN_METHOD(a2aScan, CAPPluginReturnPromise);
    CAP_PLUGIN_METHOD(a2aPaste, CAPPluginReturnPromise);
    CAP_PLUGIN_METHOD(a2aFinishImport, CAPPluginReturnPromise);
    CAP_PLUGIN_METHOD(a2aRemove, CAPPluginReturnPromise);
    CAP_PLUGIN_METHOD(a2aPickFiles, CAPPluginReturnPromise);
    CAP_PLUGIN_METHOD(a2aReadFiles, CAPPluginReturnPromise);
    CAP_PLUGIN_METHOD(a2aArtifact, CAPPluginReturnPromise);
    CAP_PLUGIN_METHOD(a2aShowFile, CAPPluginReturnPromise);
    CAP_PLUGIN_METHOD(a2aRequest, CAPPluginReturnPromise);
    CAP_PLUGIN_METHOD(a2aStream, CAPPluginReturnPromise);
    CAP_PLUGIN_METHOD(a2aCancelStream, CAPPluginReturnPromise);
    CAP_PLUGIN_METHOD(a2aHistoryRead, CAPPluginReturnPromise);
    CAP_PLUGIN_METHOD(a2aHistoryWrite, CAPPluginReturnPromise);
)
