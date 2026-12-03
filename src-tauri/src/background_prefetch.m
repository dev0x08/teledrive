#import <UIKit/UIKit.h>
#include <stdatomic.h>
#include <stdbool.h>
#include <stdint.h>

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

// iOS 26: explicit user-started batch can continue for a longer system-managed
// interval. Older SDKs/devices retain the bounded UIKit assertion above.
#import <Availability.h>
#if __IPHONE_OS_VERSION_MAX_ALLOWED >= 260000
#import <BackgroundTasks/BackgroundTasks.h>
static BGContinuedProcessingTask *continuedTask API_AVAILABLE(ios(26.0));
static NSString *continuedID;
static atomic_bool continuedAllowed = false;
static int64_t progressDone, progressTotal;
static void endContinued(BOOL success) API_AVAILABLE(ios(26.0));
static void endContinued(BOOL success) {
    atomic_store_explicit(&continuedAllowed, false, memory_order_release);
    NSString *identifier = continuedID;
    continuedID = nil;
    BGContinuedProcessingTask *previous = continuedTask;
    continuedTask = nil;
    if (previous) {
        previous.expirationHandler = nil;
        [previous setTaskCompletedWithSuccess:success];
    } else if (identifier) {
        [[BGTaskScheduler sharedScheduler] cancelTaskRequestWithIdentifier:identifier];
    }
}
#endif
bool teledrive_prefetch_continued(int action, int64_t done, int64_t total) {
#if __IPHONE_OS_VERSION_MAX_ALLOWED >= 260000
    if (@available(iOS 26.0, *)) {
        if (action == 2) return atomic_load_explicit(&continuedAllowed, memory_order_acquire);
        void (^execute)(void) = ^{
            if (action == 0 || action == 4) { endContinued(action == 4); return; }
            if (action == 3) {
                if (!continuedID || total <= 0) return;
                progressTotal = total;
                progressDone = MAX(0, MIN(done, total));
                if (continuedTask) {
                    continuedTask.progress.totalUnitCount = progressTotal;
                    continuedTask.progress.completedUnitCount = progressDone;
                }
                return;
            }
            if (action != 1 || continuedID || total <= 0 ||
                [UIApplication sharedApplication].applicationState != UIApplicationStateActive) return;
            NSString *bundle = [NSBundle mainBundle].bundleIdentifier;
            if (!bundle.length) return;
            NSString *identifier = [NSString stringWithFormat:@"%@.media-prefetch.%@", bundle, [NSUUID UUID].UUIDString];
            BGTaskScheduler *scheduler = [BGTaskScheduler sharedScheduler];
            BOOL registered = [scheduler registerForTaskWithIdentifier:identifier usingQueue:dispatch_get_main_queue() launchHandler:^(__kindof BGTask *task) {
                if (![task isKindOfClass:[BGContinuedProcessingTask class]] || ![continuedID isEqualToString:identifier]) {
                    [task setTaskCompletedWithSuccess:NO]; return;
                }
                continuedTask = (BGContinuedProcessingTask *)task;
                continuedTask.progress.totalUnitCount = progressTotal;
                continuedTask.progress.completedUnitCount = progressDone;
                continuedTask.expirationHandler = ^{
                    dispatch_async(dispatch_get_main_queue(), ^{
                        if ([continuedID isEqualToString:identifier]) endContinued(NO);
                    });
                };
            }];
            if (!registered) return;
            continuedID = identifier;
            progressTotal = total; progressDone = 0;
            BGContinuedProcessingTaskRequest *request = [[BGContinuedProcessingTaskRequest alloc] initWithIdentifier:identifier title:@"TeleDrive" subtitle:@"Downloading media"];
            request.strategy = BGContinuedProcessingTaskRequestSubmissionStrategyFail;
            NSError *error = nil;
            if (![scheduler submitTaskRequest:request error:&error]) { endContinued(NO); return; }
            atomic_store_explicit(&continuedAllowed, true, memory_order_release);
        };
        if ([NSThread isMainThread]) execute();
        else dispatch_sync(dispatch_get_main_queue(), execute);
        return atomic_load_explicit(&continuedAllowed, memory_order_acquire);
    }
#endif
    return false;
}
