#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>

#include "clr_host.h"
#include "proxy.h"
#include "ue5_bridge.h"

namespace {

HMODULE g_selfModule = nullptr;

DWORD WINAPI BootstrapWorkerThread(LPVOID) {
    if (!dgr_native::InitF1(g_selfModule)) return 0;
    dgr_native::LogInfo("BootstrapWorkerThread started");

    // The callback and watcher live for the rest of this process.
    HMODULE pinned = nullptr;
    if (!GetModuleHandleExW(GET_MODULE_HANDLE_EX_FLAG_PIN | GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS,
            reinterpret_cast<LPCWSTR>(g_selfModule), &pinned)) return 0;
    HANDLE watcher = CreateThread(nullptr, 0, dgr_native::WatchStop, nullptr, 0, nullptr);
    if (!watcher) {
        dgr_native::LogError("F8 watcher unavailable, refusing to start");
        return 0;
    }
    CloseHandle(watcher);
    if (!dgr_native::WaitForUe5Ready(60000) || !dgr_native::InstallUe5Hooks()) {
        dgr_native::StopAutomation();
        dgr_native::LogWarn("Proceeding without GameThread hook is unsafe; aborting managed bootstrap");
        return 0;
    }

    // Give UE5 a few ticks to populate g_mainThreadId & g_lastWorld before starting CLR.
    Sleep(400);

    if (!dgr_native::StartManagedHost(g_selfModule)) {
        dgr_native::StopAutomation();
        dgr_native::LogError("Managed host failed to start; input remains disabled");
    }
    return 0;
}

} // namespace

BOOL APIENTRY DllMain(HMODULE hModule, DWORD ul_reason_for_call, LPVOID reserved) {
    if (ul_reason_for_call == DLL_PROCESS_ATTACH) {
        g_selfModule = hModule;
        DisableThreadLibraryCalls(hModule);
        SetupVersionProxy();
        HANDLE hThread = CreateThread(nullptr, 0, BootstrapWorkerThread, nullptr, 0, nullptr);
        if (hThread) {
            CloseHandle(hThread);
        }
    } else if (ul_reason_for_call == DLL_PROCESS_DETACH && !reserved) {
        dgr_native::ShutdownManagedHost();
        dgr_native::UninstallUe5Hooks();
        CleanupVersionProxy();
    }
    return TRUE;
}
