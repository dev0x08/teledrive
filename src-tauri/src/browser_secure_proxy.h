#import <Foundation/Foundation.h>
#import <WebKit/WebKit.h>

// Foreground, loopback-only HTTPS CONNECT relay with encrypted DNS.
// All public methods and callbacks run on the main queue.
@interface TDSecureBrowserProxy : NSObject
@property(nonatomic,readonly) BOOL ready;
- (void)startWithCompletion:(void (^)(NSArray * _Nullable configurations, NSString * _Nullable error))completion;
- (void)stop;
@end
