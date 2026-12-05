#import <Foundation/Foundation.h>
#import <LocalAuthentication/LocalAuthentication.h>
#import <Security/Security.h>

bool teledrive_can_authenticate_biometrics(int *out_biometry_type) {
    @autoreleasepool {
        LAContext *context = [[LAContext alloc] init];
        NSError *error = nil;
        // LAPolicyDeviceOwnerAuthentication checks for biometrics OR device passcode
        BOOL canAuth = [context canEvaluatePolicy:LAPolicyDeviceOwnerAuthentication error:&error];
        if (out_biometry_type) {
            *out_biometry_type = (int)context.biometryType;
        }
        return canAuth;
    }
}

bool teledrive_authenticate_device_owner(const char *reason_utf8, bool biometrics_only, bool passcode_only) {
    @autoreleasepool {
        LAContext *context = [[LAContext alloc] init];
        NSString *reason = reason_utf8 ? [NSString stringWithUTF8String:reason_utf8] : @"Unlock TeleDrive";
        
        dispatch_semaphore_t sem = dispatch_semaphore_create(0);
        __block BOOL authSuccess = NO;
        
        LAPolicy policy = biometrics_only ? LAPolicyDeviceOwnerAuthenticationWithBiometrics : LAPolicyDeviceOwnerAuthentication;
        if (biometrics_only) {
            context.localizedFallbackTitle = @"";
            if (![context canEvaluatePolicy:policy error:nil]) return false;
        }
        void (^reply)(BOOL,NSError *) = ^(BOOL success, __unused NSError *error) {
            authSuccess = success;
            dispatch_semaphore_signal(sem);
        };
        if (passcode_only) {
            // A devicePasscode access-control constraint excludes Face ID/Touch ID.
            SecAccessControlRef constraint = SecAccessControlCreateWithFlags(
                kCFAllocatorDefault, kSecAttrAccessibleWhenPasscodeSetThisDeviceOnly,
                kSecAccessControlDevicePasscode, NULL);
            if (!constraint) return false;
            [context evaluateAccessControl:constraint operation:LAAccessControlOperationUseItem
                          localizedReason:reason reply:reply];
            CFRelease(constraint);
        } else {
            [context evaluatePolicy:policy localizedReason:reason reply:reply];
        }
        
        // Wait for user to interact with the biometric or password prompt
        dispatch_semaphore_wait(sem, DISPATCH_TIME_FOREVER);
        return authSuccess;
    }
}

#import <TargetConditionals.h>
#if TARGET_OS_IOS
#import <UserNotifications/UserNotifications.h>

void teledrive_request_transfer_notifications(void) {
    @autoreleasepool {
        UNUserNotificationCenter *center = [UNUserNotificationCenter currentNotificationCenter];
        [center getNotificationSettingsWithCompletionHandler:^(UNNotificationSettings *settings) {
            if (settings.authorizationStatus != UNAuthorizationStatusNotDetermined) return;
            dispatch_async(dispatch_get_main_queue(), ^{
                static BOOL requesting = NO;
                if (requesting) return;
                requesting = YES;
                [center requestAuthorizationWithOptions:(UNAuthorizationOptionAlert | UNAuthorizationOptionSound)
                    completionHandler:^(BOOL granted, NSError *error) {
                        dispatch_async(dispatch_get_main_queue(), ^{ requesting = NO; });
                    }];
            });
        }];
    }
}

void teledrive_notify_transfer_complete(bool upload, bool vietnamese) {
    @autoreleasepool {
        UNUserNotificationCenter *center = [UNUserNotificationCenter currentNotificationCenter];
        [center getNotificationSettingsWithCompletionHandler:^(UNNotificationSettings *settings) {
            if (settings.authorizationStatus != UNAuthorizationStatusAuthorized &&
                settings.authorizationStatus != UNAuthorizationStatusProvisional) return;
            UNMutableNotificationContent *content = [[UNMutableNotificationContent alloc] init];
            content.title = @"TeleDrive";
            content.body = vietnamese ? (upload ? @"Tải lên hoàn tất" : @"Tải xuống hoàn tất") :
                (upload ? @"Upload completed" : @"Download completed");
            content.sound = [UNNotificationSound defaultSound];
            UNNotificationRequest *request = [UNNotificationRequest requestWithIdentifier:[[NSUUID UUID] UUIDString]
                content:content trigger:nil];
            [center addNotificationRequest:request withCompletionHandler:nil];
        }];
    }
}
#endif

#if TARGET_OS_IOS
#import <mach/mach_time.h>
#import <stdlib.h>
#import <string.h>
// This-device-only Keychain item; inaccessible while the device is locked.
char *teledrive_recovery_record(const char *op, const char *key, const char *value) {
 @autoreleasepool {
  NSString *operation=[NSString stringWithUTF8String:op];
  NSString *account=[NSString stringWithUTF8String:key];
  NSDictionary *query=@{(__bridge id)kSecClass:(__bridge id)kSecClassGenericPassword,
    (__bridge id)kSecAttrService:@"TeleDrive.PINRecovery.v1",(__bridge id)kSecAttrAccount:account};
  OSStatus status=errSecParam;
  NSString *result=nil;
  if([operation isEqualToString:@"get"]){
   NSMutableDictionary *q=[query mutableCopy];q[(__bridge id)kSecReturnData]=@YES;
   q[(__bridge id)kSecMatchLimit]=(__bridge id)kSecMatchLimitOne;
   CFTypeRef data=NULL;status=SecItemCopyMatching((__bridge CFDictionaryRef)q,&data);
   if(status==errSecSuccess&&data)result=[[NSString alloc] initWithData:CFBridgingRelease(data) encoding:NSUTF8StringEncoding];
   if(status==errSecItemNotFound)return strdup("null");
  }else if([operation isEqualToString:@"set"]&&value){
   NSData *data=[[NSString stringWithUTF8String:value] dataUsingEncoding:NSUTF8StringEncoding];
   NSDictionary *attrs=@{(__bridge id)kSecValueData:data};
   status=SecItemUpdate((__bridge CFDictionaryRef)query,(__bridge CFDictionaryRef)attrs);
   if(status==errSecItemNotFound){
    NSMutableDictionary *item=[query mutableCopy];[item addEntriesFromDictionary:attrs];
    item[(__bridge id)kSecAttrAccessible]=(__bridge id)kSecAttrAccessibleWhenUnlockedThisDeviceOnly;
    status=SecItemAdd((__bridge CFDictionaryRef)item,NULL);
   }
   result=@"true";
  }else if([operation isEqualToString:@"delete"]){
   status=SecItemDelete((__bridge CFDictionaryRef)query);if(status==errSecItemNotFound)status=errSecSuccess;result=@"true";
  }
  if(status!=errSecSuccess||!result)return NULL;
  return strdup(result.UTF8String);
 }
}
void teledrive_recovery_free(char *p){free(p);}
double teledrive_recovery_monotonic_ms(void){
 mach_timebase_info_data_t info;mach_timebase_info(&info);
 return (double)mach_continuous_time()*info.numer/info.denom/1000000.0;
}
void teledrive_notify_recovery(bool vietnamese){
 @autoreleasepool{
  UNUserNotificationCenter *center=[UNUserNotificationCenter currentNotificationCenter];
  [center getNotificationSettingsWithCompletionHandler:^(UNNotificationSettings *s){
   if(s.authorizationStatus!=UNAuthorizationStatusAuthorized&&s.authorizationStatus!=UNAuthorizationStatusProvisional)return;
   UNMutableNotificationContent *c=[UNMutableNotificationContent new];c.title=@"TeleDrive";
   c.body=vietnamese?@"Có yêu cầu khôi phục mật mã. Nếu không phải bạn, hãy mở TeleDrive bằng PIN cũ để hủy.":@"A passcode recovery was requested. Unlock with your existing PIN to cancel if this was not you.";
   c.sound=UNNotificationSound.defaultSound;
   [center addNotificationRequest:[UNNotificationRequest requestWithIdentifier:NSUUID.UUID.UUIDString content:c trigger:nil] withCompletionHandler:nil];
  }];
 }
}
#endif
