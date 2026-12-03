#import <UIKit/UIKit.h>
#include <stdatomic.h>
#include <stdbool.h>

// One bounded UIApplication assertion for the current foreground-started transfer.
// UIKit owns the deadline; no audio trick, relaunch or infinite renewal.
static UIBackgroundTaskIdentifier task;
static BOOL hasTask = NO;
static atomic_bool permitted = false;

static void finish(void) {
    atomic_store_explicit(&permitted, false, memory_order_release);
    if (!hasTask) return;
    UIBackgroundTaskIdentifier previous = task;
    hasTask = NO;
    task = UIBackgroundTaskInvalid;
    [[UIApplication sharedApplication] endBackgroundTask:previous];
}

bool teledrive_prefetch_background(int action) {
    if (action == 2) return atomic_load_explicit(&permitted, memory_order_acquire);
    void (^execute)(void) = ^{
        if (action == 0) { finish(); return; }
        if (action != 1 || hasTask) return;
        UIApplication *app = [UIApplication sharedApplication];
        if (app.applicationState == UIApplicationStateBackground) return;
        task = [app beginBackgroundTaskWithName:@"TeleDrive media cache" expirationHandler:^{
            finish();
        }];
        hasTask = task != UIBackgroundTaskInvalid;
        atomic_store_explicit(&permitted, hasTask, memory_order_release);
    };
    if ([NSThread isMainThread]) execute();
    else dispatch_sync(dispatch_get_main_queue(), execute);
    return atomic_load_explicit(&permitted, memory_order_acquire);
}
