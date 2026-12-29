#include <CoreFoundation/CoreFoundation.h>
#include <stddef.h>
#include <stdint.h>

typedef struct napi_env__* napi_env;
typedef struct napi_value__* napi_value;
typedef struct napi_callback_info__* napi_callback_info;
typedef napi_value (*napi_callback)(napi_env, napi_callback_info);

extern int napi_create_function(napi_env env, const char* utf8name, size_t length, napi_callback cb, void* data, napi_value* result);
extern int napi_set_named_property(napi_env env, napi_value object, const char* utf8name, napi_value value);
extern int napi_get_undefined(napi_env env, napi_value* result);

static napi_value Pump(napi_env env, napi_callback_info info) {
    (void)info;
    CFRunLoopRunInMode(kCFRunLoopDefaultMode, 0.02, false);
    napi_value undef = NULL;
    napi_get_undefined(env, &undef);
    return undef;
}

__attribute__((visibility("default")))
napi_value napi_register_module_v1(napi_env env, napi_value exports) {
    napi_value fn = NULL;
    napi_create_function(env, "pump", 4, Pump, NULL, &fn);
    napi_set_named_property(env, exports, "pump", fn);
    return exports;
}
