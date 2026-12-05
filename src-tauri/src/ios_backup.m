#import <Foundation/Foundation.h>
#import <UIKit/UIKit.h>
#import <Photos/Photos.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>
#import <string.h>
#import <stdlib.h>

static NSString *const PhotoRoot=@"/__td_ios_photos__/Photos";
static NSString *const VideoRoot=@"/__td_ios_photos__/Videos";
static NSMutableArray<NSURL *> *scopes;
static NSMutableDictionary<NSString *, PHAssetResource *> *resources;
static NSString *activeAccount;
static NSArray<NSString *> *activePaths;
static NSObject *leaseLock;
static UIViewController *presenter(void){
 for(UIScene *scene in UIApplication.sharedApplication.connectedScenes){
  if(scene.activationState!=UISceneActivationStateForegroundActive||![scene isKindOfClass:UIWindowScene.class])continue;
  for(UIWindow *w in ((UIWindowScene *)scene).windows)if(w.isKeyWindow){
   UIViewController *v=w.rootViewController;while(v.presentedViewController)v=v.presentedViewController;return v;
  }
 }return nil;
}
static NSDictionary *fail(NSString *s){return @{@"error":s?:@"Unknown backup error"};}
static NSString *bookmarkKey(NSString *account){return [@"td.backup.bookmarks." stringByAppendingString:account];}
static void endLease(void){
 for(NSURL *url in scopes)[url stopAccessingSecurityScopedResource];
 scopes=nil;resources=nil;activeAccount=nil;activePaths=nil;
}
@interface TDBackupPicker:NSObject<UIDocumentPickerDelegate>
@property(nonatomic,copy) void(^done)(NSDictionary *);
@property(nonatomic,strong) UIDocumentPickerViewController *picker;
@property(nonatomic,copy) NSString *account;
@end
static TDBackupPicker *currentPicker;
@implementation TDBackupPicker
- (void)finish:(NSDictionary *)result{
 if(self.done){void(^cb)(NSDictionary *)=self.done;self.done=nil;cb(result);}
 if(currentPicker==self)currentPicker=nil;
}
- (void)documentPickerWasCancelled:(UIDocumentPickerViewController *)controller{(void)controller;[self finish:@{@"cancelled":@YES}];}
- (void)documentPicker:(UIDocumentPickerViewController *)controller didPickDocumentsAtURLs:(NSArray<NSURL *> *)urls{
 (void)controller;NSURL *url=urls.firstObject;
 if(!url||![url startAccessingSecurityScopedResource]){[self finish:fail(@"Folder permission unavailable")];return;}
 NSError *error=nil;NSNumber *directory=nil;
 [url getResourceValue:&directory forKey:NSURLIsDirectoryKey error:&error];
 NSData *bookmark=directory.boolValue?[url bookmarkDataWithOptions:0 includingResourceValuesForKeys:nil relativeToURL:nil error:&error]:nil;
 NSString *path=url.path.stringByStandardizingPath;
 if(bookmark&&path.length){
  NSMutableDictionary *bookmarks=[[[NSUserDefaults standardUserDefaults] dictionaryForKey:bookmarkKey(self.account)] mutableCopy]?:[NSMutableDictionary dictionary];
  if(bookmarks.count>=5&&!bookmarks[path]){[url stopAccessingSecurityScopedResource];[self finish:fail(@"Maximum five folders")];return;}
  bookmarks[path]=bookmark;
  [[NSUserDefaults standardUserDefaults] setObject:bookmarks forKey:bookmarkKey(self.account)];
 }
 [url stopAccessingSecurityScopedResource];
 [self finish:bookmark&&path.length?@{@"path":path}:fail(error.localizedDescription?:@"Cannot persist folder permission")];
}
@end

static NSDictionary *pick(NSString *account){
 dispatch_semaphore_t sem=dispatch_semaphore_create(0);__block NSDictionary *answer=nil;
 dispatch_async(dispatch_get_main_queue(),^{
  UIViewController *v=presenter();if(!v||currentPicker){answer=fail(@"Folder picker unavailable");dispatch_semaphore_signal(sem);return;}
  TDBackupPicker *p=[TDBackupPicker new];p.account=account;
  p.done=^(NSDictionary *value){answer=value;dispatch_semaphore_signal(sem);};
  if(@available(iOS 14.0,*))p.picker=[[UIDocumentPickerViewController alloc] initForOpeningContentTypes:@[UTTypeFolder] asCopy:NO];
  else p.picker=[[UIDocumentPickerViewController alloc] initWithDocumentTypes:@[@"public.folder"] inMode:UIDocumentPickerModeOpen];
  p.picker.delegate=p;p.picker.allowsMultipleSelection=NO;currentPicker=p;
  [v presentViewController:p.picker animated:YES completion:nil];
 });
 // The user owns the picker interaction. Do not block the main queue.
 dispatch_semaphore_wait(sem,DISPATCH_TIME_FOREVER);return answer?:fail(@"Folder picker failed");
}
static PHAuthorizationStatus photoStatus(void){
 if(@available(iOS 14.0,*))return [PHPhotoLibrary authorizationStatusForAccessLevel:PHAccessLevelReadWrite];
 return [PHPhotoLibrary authorizationStatus];
}
static NSString *photoLabel(PHAuthorizationStatus status){
 if(status==PHAuthorizationStatusAuthorized)return @"authorized";
 if(@available(iOS 14.0,*)){if(status==PHAuthorizationStatusLimited)return @"limited";}
 return status==PHAuthorizationStatusNotDetermined?@"notDetermined":@"denied";
}
static NSDictionary *photoPermission(BOOL request){
 PHAuthorizationStatus status=photoStatus();
 if(request&&status==PHAuthorizationStatusNotDetermined){
  dispatch_semaphore_t sem=dispatch_semaphore_create(0);
  dispatch_async(dispatch_get_main_queue(),^{
   void(^done)(PHAuthorizationStatus)=^(PHAuthorizationStatus s){(void)s;dispatch_semaphore_signal(sem);};
   if(@available(iOS 14.0,*))[PHPhotoLibrary requestAuthorizationForAccessLevel:PHAccessLevelReadWrite handler:done];
   else [PHPhotoLibrary requestAuthorization:done];
  });dispatch_semaphore_wait(sem,DISPATCH_TIME_FOREVER);status=photoStatus();
 }return @{@"permission":photoLabel(status)};
}
static NSString *hexID(NSString *identifier){
 NSData *data=[identifier dataUsingEncoding:NSUTF8StringEncoding];const unsigned char *p=data.bytes;
 NSMutableString *s=[NSMutableString string];for(NSUInteger i=0;i<data.length;i++)[s appendFormat:@"%02x",p[i]];return s;
}
static NSDictionary *beginLease(NSString *account,NSArray *paths){
 endLease();scopes=[NSMutableArray array];resources=[NSMutableDictionary dictionary];
 NSDictionary *bookmarks=[[NSUserDefaults standardUserDefaults] dictionaryForKey:bookmarkKey(account)]?:@{};
 for(NSString *path in paths){
  if([path isEqualToString:PhotoRoot]||[path isEqualToString:VideoRoot])continue;
  NSData *bookmark=bookmarks[path];BOOL stale=NO;NSError *error=nil;
  NSURL *url=bookmark?[NSURL URLByResolvingBookmarkData:bookmark options:0 relativeToURL:nil bookmarkDataIsStale:&stale error:&error]:nil;
  if(!url||stale||![url.path.stringByStandardizingPath isEqualToString:path]||![url startAccessingSecurityScopedResource]){
   endLease();return fail(@"Folder permission expired or folder moved. Select it again.");
  }
  [scopes addObject:url];
 }
 activeAccount=account;activePaths=[paths copy];return @{@"ok":@YES};
}
static NSDictionary *photoInventory(NSString *account){
 if(![activeAccount isEqualToString:account])return fail(@"No active backup lease");
 NSString *permission=photoLabel(photoStatus());
 if(![@[@"authorized",@"limited"] containsObject:permission])return fail(@"Photo library permission unavailable");
 [resources removeAllObjects];NSMutableArray *rows=[NSMutableArray array];
 PHFetchResult<PHAsset *> *assets=[PHAsset fetchAssetsWithOptions:nil];
 for(NSUInteger assetIndex=0;assetIndex<assets.count;assetIndex++){
  PHAsset *asset=[assets objectAtIndex:assetIndex];
  NSString *root=asset.mediaType==PHAssetMediaTypeImage?PhotoRoot:asset.mediaType==PHAssetMediaTypeVideo?VideoRoot:nil;
  if(!root||![activePaths containsObject:root])continue;
  NSArray<PHAssetResource *> *items=[PHAssetResource assetResourcesForAsset:asset];NSUInteger index=0,found=0;
  for(PHAssetResource *resource in items){
   NSUInteger n=index++;
   if(resource.type!=PHAssetResourceTypePhoto&&resource.type!=PHAssetResourceTypeVideo&&resource.type!=PHAssetResourceTypeAlternatePhoto&&resource.type!=PHAssetResourceTypePairedVideo)continue;
   NSString *name=resource.originalFilename.lastPathComponent;
   if(!name.length||[name isEqualToString:@"."]||[name isEqualToString:@".."])return fail(@"Photo resource has no valid filename");
   NSString *rel=[NSString stringWithFormat:@"%@/%lu/%@",hexID(asset.localIdentifier),(unsigned long)n,name];
   NSString *path=[root stringByAppendingPathComponent:rel];
   resources[path]=resource;found++;
   NSTimeInterval stamp=(asset.modificationDate?:asset.creationDate?:[NSDate dateWithTimeIntervalSince1970:0]).timeIntervalSince1970;
   [rows addObject:@{@"absPath":path,@"relPath":rel,@"size":@(-1),@"mtimeMs":@((long long)(stamp*1000))}];
  }
  if(!found)return fail(@"An asset has no supported original resource");
 }
 return @{@"files":rows,@"permission":permission};
}
static NSDictionary *exportResource(NSString *account,NSString *path,NSString *cache){
 if(![activeAccount isEqualToString:account]||!resources[path])return fail(@"Photo resource is not authorized");
 PHAssetResource *resource=resources[path];NSFileManager *fm=NSFileManager.defaultManager;
 NSString *dir=[cache stringByAppendingPathComponent:@"ios_backup_stage_v1"];
 NSError *error=nil;
 if(![fm createDirectoryAtPath:dir withIntermediateDirectories:YES attributes:@{NSFileProtectionKey:NSFileProtectionCompleteUntilFirstUserAuthentication} error:&error])return fail(error.localizedDescription);
 NSString *output=[dir stringByAppendingPathComponent:NSUUID.UUID.UUIDString];
 NSURL *url=[NSURL fileURLWithPath:output];PHAssetResourceRequestOptions *opts=[PHAssetResourceRequestOptions new];
 // No implicit iCloud downloads over cellular. JS permits this operation only on Wi-Fi.
 opts.networkAccessAllowed=YES;
 dispatch_semaphore_t sem=dispatch_semaphore_create(0);__block NSError *failure=nil;__block BOOL expired=NO;NSObject *lock=[NSObject new];
 [[PHAssetResourceManager defaultManager] writeDataForAssetResource:resource toFile:url options:opts completionHandler:^(NSError *err){
  @synchronized(lock){failure=err;if(expired)[fm removeItemAtURL:url error:nil];}dispatch_semaphore_signal(sem);
 }];
 if(dispatch_semaphore_wait(sem,dispatch_time(DISPATCH_TIME_NOW,300*NSEC_PER_SEC))!=0){
  @synchronized(lock){expired=YES;}[fm removeItemAtURL:url error:nil];return fail(@"Photo export timed out");
 }
 NSDictionary *attrs=[fm attributesOfItemAtPath:output error:&error];
 if(failure||!attrs){[fm removeItemAtURL:url error:nil];return fail(failure.localizedDescription?:error.localizedDescription);}
 return @{@"path":output,@"size":attrs[NSFileSize]?:@0};
}

static NSDictionary *exportFolderFile(NSString *account,NSString *path,NSString *cache,NSNumber *expectedSize,NSNumber *expectedMtime){
 if(![activeAccount isEqualToString:account])return fail(@"No active backup lease");
 NSString *real=path.stringByResolvingSymlinksInPath.stringByStandardizingPath;BOOL allowed=NO;
 for(NSURL *root in scopes){
  NSString *base=root.path.stringByResolvingSymlinksInPath.stringByStandardizingPath;
  if([real hasPrefix:[base stringByAppendingString:@"/"]]){allowed=YES;break;}
 }
 if(!allowed)return fail(@"File outside the selected folders");
 NSFileManager *fm=NSFileManager.defaultManager;NSString *dir=[cache stringByAppendingPathComponent:@"ios_backup_stage_v1"];
 NSError *error=nil;if(![fm createDirectoryAtPath:dir withIntermediateDirectories:YES attributes:@{NSFileProtectionKey:NSFileProtectionCompleteUntilFirstUserAuthentication} error:&error])return fail(error.localizedDescription);
 NSURL *out=[NSURL fileURLWithPath:[dir stringByAppendingPathComponent:NSUUID.UUID.UUIDString]];
 __block NSError *copyError=nil;__block BOOL copied=NO;
 NSFileCoordinator *coordinator=[[NSFileCoordinator alloc] initWithFilePresenter:nil];
 [coordinator coordinateReadingItemAtURL:[NSURL fileURLWithPath:real] options:0 error:&error byAccessor:^(NSURL *url){
  NSError *localError=nil;
  NSDictionary *before=[fm attributesOfItemAtPath:url.path error:&localError];if(localError){copyError=localError;return;}
  if(!before||![before[NSFileType] isEqualToString:NSFileTypeRegular]||[before[NSFileSize] unsignedLongLongValue]!=expectedSize.unsignedLongLongValue||llabs((long long)([before[NSFileModificationDate] timeIntervalSince1970]*1000)-expectedMtime.longLongValue)>1000)return;
  if(![fm copyItemAtURL:url toURL:out error:&localError]){copyError=localError;return;}
  NSDictionary *after=[fm attributesOfItemAtPath:url.path error:&localError];copyError=localError;
  copied=after&&[after[NSFileSize] isEqual:before[NSFileSize]]&&[after[NSFileModificationDate] isEqual:before[NSFileModificationDate]];
 }];
 NSDictionary *attrs=[fm attributesOfItemAtPath:out.path error:nil];
 if(error||copyError||!copied||[attrs[NSFileSize] unsignedLongLongValue]!=expectedSize.unsignedLongLongValue){[fm removeItemAtURL:out error:nil];return fail(error.localizedDescription?:copyError.localizedDescription?:@"Source changed or could not be read. Retry backup.");}
 return @{@"path":out.path,@"size":attrs[NSFileSize]};
}
char *teledrive_ios_backup(const char *json,const char *cachePath){
 @autoreleasepool{
  static dispatch_once_t once;dispatch_once(&once,^{leaseLock=[NSObject new];});
  NSData *data=[[NSString stringWithUTF8String:json] dataUsingEncoding:NSUTF8StringEncoding];
  NSDictionary *req=[NSJSONSerialization JSONObjectWithData:data options:0 error:nil];NSDictionary *result=nil;
  NSString *account=req[@"account"],*op=req[@"op"];
  if(![account isKindOfClass:NSString.class]||account.length!=64||[account rangeOfCharacterFromSet:[[NSCharacterSet characterSetWithCharactersInString:@"0123456789abcdef"] invertedSet]].location!=NSNotFound)result=fail(@"Invalid account");
  else if([op isEqualToString:@"pick"])result=pick(account);
  else if([op isEqualToString:@"permission"])result=photoPermission([req[@"request"] boolValue]);
  else @synchronized(leaseLock){
   if([op isEqualToString:@"begin"]){
    // Remove abandoned temporary snapshots from earlier process lifetimes.
    NSString *dir=[[NSString stringWithUTF8String:cachePath] stringByAppendingPathComponent:@"ios_backup_stage_v1"];NSFileManager *fm=NSFileManager.defaultManager;
    for(NSString *name in [fm contentsOfDirectoryAtPath:dir error:nil]){
     NSString *path=[dir stringByAppendingPathComponent:name];NSDictionary *attrs=[fm attributesOfItemAtPath:path error:nil];NSDate *modified=attrs[NSFileModificationDate];
     if(modified&&[modified timeIntervalSinceNow]<-86400)[fm removeItemAtPath:path error:nil];
    }
    result=beginLease(account,req[@"paths"]);
   }
   else if([op isEqualToString:@"end"]){if([activeAccount isEqualToString:account])endLease();result=@{@"ok":@YES};}
   else if([op isEqualToString:@"inventory"])result=photoInventory(account);
   else if([op isEqualToString:@"export"])result=exportResource(account,req[@"path"],[NSString stringWithUTF8String:cachePath]);
   else if([op isEqualToString:@"exportFolder"])result=exportFolderFile(account,req[@"path"],[NSString stringWithUTF8String:cachePath],req[@"size"],req[@"mtimeMs"]);
   else if([op isEqualToString:@"forget"]){
    NSMutableDictionary *bookmarks=[[[NSUserDefaults standardUserDefaults] dictionaryForKey:bookmarkKey(account)] mutableCopy]?:[NSMutableDictionary dictionary];
    [bookmarks removeObjectForKey:req[@"path"]];[[NSUserDefaults standardUserDefaults] setObject:bookmarks forKey:bookmarkKey(account)];result=@{@"ok":@YES};
   }else result=fail(@"Unknown backup operation");
  }
  NSData *encoded=[NSJSONSerialization dataWithJSONObject:result?:fail(@"Backup failed") options:0 error:nil];
  NSString *out=[[NSString alloc] initWithData:encoded encoding:NSUTF8StringEncoding];
  return strdup(out.UTF8String?:"{\"error\":\"Encoding failed\"}");
 }
}
void teledrive_ios_backup_free(char *p){free(p);}
