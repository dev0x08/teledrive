#import <Foundation/Foundation.h>
#import <Network/Network.h>
#include <stdatomic.h>
// 0 unknown, 1 offline, 2 Wi-Fi/unmetered, 3 cellular/expensive, 4 constrained.
static atomic_int status = 0;
static nw_path_monitor_t monitor;
int teledrive_network_status(void) {
    static dispatch_once_t once;
    dispatch_once(&once, ^{
        monitor = nw_path_monitor_create();
        nw_path_monitor_set_queue(monitor, dispatch_queue_create("com.teledrive.network", DISPATCH_QUEUE_SERIAL));
        nw_path_monitor_set_update_handler(monitor, ^(nw_path_t path) {
            int next = 0;
            if (nw_path_get_status(path) != nw_path_status_satisfied) next = 1;
            else if (nw_path_is_constrained(path)) next = 4;
            else if (nw_path_is_expensive(path) || nw_path_uses_interface_type(path, nw_interface_type_cellular)) next = 3;
            else if (nw_path_uses_interface_type(path, nw_interface_type_wifi) || nw_path_uses_interface_type(path, nw_interface_type_wired)) next = 2;
            atomic_store_explicit(&status, next, memory_order_release);
        });
        nw_path_monitor_start(monitor);
    });
    return atomic_load_explicit(&status, memory_order_acquire);
}
