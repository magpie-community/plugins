/*
 * winpump.c - minimal Windows message-queue pump as an N-API addon.
 *
 * The Turing Shield SDK on Windows may dispatch async completions onto the
 * thread's Win32 message queue. Plain Node's libuv loop does not pump it, so
 * this addon drains PeekMessage/DispatchMessage while awaiting a device token.
 *
 * N-API entry points are resolved dynamically from the host executable so the
 * addon builds with MSVC or clang-cl without linking node.lib.
 */
#include <windows.h>
#include <stddef.h>
#include <stdint.h>

typedef struct napi_env__* napi_env;
typedef struct napi_value__* napi_value;
typedef struct napi_callback_info__* napi_callback_info;
typedef napi_value (*napi_callback)(napi_env, napi_callback_info);

typedef int (*napi_create_function_fn)(napi_env, const char*, size_t, napi_callback, void*, napi_value*);
typedef int (*napi_set_named_property_fn)(napi_env, napi_value, const char*, napi_value);
typedef int (*napi_get_undefined_fn)(napi_env, napi_value*);

static napi_create_function_fn p_create_function = NULL;
static napi_set_named_property_fn p_set_named_property = NULL;
static napi_get_undefined_fn p_get_undefined = NULL;

static void resolve_napi_from(HMODULE mod) {
    if (!mod) return;
    if (!p_create_function) {
        p_create_function = (napi_create_function_fn)(void*)GetProcAddress(mod, "napi_create_function");
    }
    if (!p_set_named_property) {
        p_set_named_property = (napi_set_named_property_fn)(void*)GetProcAddress(mod, "napi_set_named_property");
    }
    if (!p_get_undefined) {
        p_get_undefined = (napi_get_undefined_fn)(void*)GetProcAddress(mod, "napi_get_undefined");
    }
}

static void resolve_napi(void) {
    // node.exe exports napi_* on Windows; some hosts ship them in node.dll.
    resolve_napi_from(GetModuleHandleW(NULL));
    if (!p_create_function) resolve_napi_from(GetModuleHandleW(L"node.dll"));
}

static napi_value Pump(napi_env env, napi_callback_info info) {
    MSG msg;
    int pumped = 0;
    (void)info;
    while (pumped < 256 && PeekMessageW(&msg, NULL, 0, 0, PM_REMOVE)) {
        TranslateMessage(&msg);
        DispatchMessageW(&msg);
        pumped++;
    }
    napi_value undef = NULL;
    if (p_get_undefined) p_get_undefined(env, &undef);
    return undef;
}

__declspec(dllexport)
napi_value napi_register_module_v1(napi_env env, napi_value exports) {
    napi_value fn = NULL;
    resolve_napi();
    if (p_create_function) p_create_function(env, "pump", 4, Pump, NULL, &fn);
    if (p_set_named_property && fn) p_set_named_property(env, exports, "pump", fn);
    return exports;
}
