#import <Foundation/Foundation.h>
#import <AVFoundation/AVFoundation.h>
#import <MediaPlayer/MediaPlayer.h>
#import <math.h>
#include <stdbool.h>

typedef struct { double time; double duration; double rate; double volume; bool playing; bool loading; bool error; } TDStatus;
static AVPlayer *player;
static NSString *currentToken;
static NSString *trackTitle;
static id timeObserver;
static id endObserver;
static id routeObserver;
static id interruptionObserver;
static BOOL wantsPlay;
static float desiredRate = 1.0f;
static float desiredVolume = 1.0f;

static double seconds(CMTime t) {
    double value=CMTimeGetSeconds(t); return isfinite(value)&&value>=0?value:0;
}
static void publish(void) {
    if (!player) return;
    double duration=seconds(player.currentItem.duration);
    NSMutableDictionary *info=[@{MPMediaItemPropertyTitle:trackTitle?:@"TeleDrive",
        MPMediaItemPropertyArtist:@"TeleDrive",
        MPNowPlayingInfoPropertyElapsedPlaybackTime:@(seconds(player.currentTime)),
        MPNowPlayingInfoPropertyPlaybackRate:@(player.rate),
        MPNowPlayingInfoPropertyDefaultPlaybackRate:@(desiredRate)} mutableCopy];
    if(duration>0)info[MPMediaItemPropertyPlaybackDuration]=@(duration);
    [MPNowPlayingInfoCenter defaultCenter].nowPlayingInfo=info;
}
static BOOL resumeAudio(void) {
    if(!player)return NO;
    NSError *error=nil;
    if(![[AVAudioSession sharedInstance] setActive:YES error:&error])return NO;
    wantsPlay=YES;
    [player playImmediatelyAtRate:desiredRate];
    publish();return YES;
}
static void pauseAudio(void) { wantsPlay=NO;[player pause];publish(); }
static void seekAudio(double time) {
    if(!player||!isfinite(time))return;
    double duration=seconds(player.currentItem.duration);
    if(duration<=0)return;
    double target=fmax(0,fmin(time,duration));
    AVPlayer *seekingPlayer=player;
    [seekingPlayer seekToTime:CMTimeMakeWithSeconds(target,600) completionHandler:^(BOOL finished){
        if(finished)dispatch_async(dispatch_get_main_queue(),^{if(player==seekingPlayer)publish();});
    }];
}
static void stopAudio(void) {
    wantsPlay=NO;
    if(timeObserver&&player)[player removeTimeObserver:timeObserver];
    if(endObserver)[[NSNotificationCenter defaultCenter] removeObserver:endObserver];
    if(routeObserver)[[NSNotificationCenter defaultCenter] removeObserver:routeObserver];
    if(interruptionObserver)[[NSNotificationCenter defaultCenter] removeObserver:interruptionObserver];
    timeObserver=nil;endObserver=nil;routeObserver=nil;interruptionObserver=nil;
    [player pause];[player replaceCurrentItemWithPlayerItem:nil];player=nil;
    currentToken=nil;trackTitle=nil;
    [MPNowPlayingInfoCenter defaultCenter].nowPlayingInfo=nil;
    MPRemoteCommandCenter *center=[MPRemoteCommandCenter sharedCommandCenter];
    center.playCommand.enabled=NO;center.pauseCommand.enabled=NO;center.togglePlayPauseCommand.enabled=NO;center.changePlaybackPositionCommand.enabled=NO;center.skipForwardCommand.enabled=NO;center.skipBackwardCommand.enabled=NO;
    [[AVAudioSession sharedInstance] setActive:NO withOptions:AVAudioSessionSetActiveOptionNotifyOthersOnDeactivation error:nil];
}
static void installCommands(void) {
    static dispatch_once_t once;
    MPRemoteCommandCenter *center=[MPRemoteCommandCenter sharedCommandCenter];
    dispatch_once(&once,^{
        [center.playCommand addTargetWithHandler:^MPRemoteCommandHandlerStatus(MPRemoteCommandEvent *event){
            dispatch_async(dispatch_get_main_queue(),^{resumeAudio();});return MPRemoteCommandHandlerStatusSuccess;
        }];
        [center.pauseCommand addTargetWithHandler:^MPRemoteCommandHandlerStatus(MPRemoteCommandEvent *event){
            dispatch_async(dispatch_get_main_queue(),^{pauseAudio();});return MPRemoteCommandHandlerStatusSuccess;
        }];
        [center.togglePlayPauseCommand addTargetWithHandler:^MPRemoteCommandHandlerStatus(MPRemoteCommandEvent *event){
            dispatch_async(dispatch_get_main_queue(),^{if(wantsPlay)pauseAudio();else resumeAudio();});return MPRemoteCommandHandlerStatusSuccess;
        }];
        [center.skipForwardCommand addTargetWithHandler:^MPRemoteCommandHandlerStatus(MPRemoteCommandEvent *event){
            dispatch_async(dispatch_get_main_queue(),^{seekAudio(seconds(player.currentTime)+15);});return MPRemoteCommandHandlerStatusSuccess;
        }];
        [center.skipBackwardCommand addTargetWithHandler:^MPRemoteCommandHandlerStatus(MPRemoteCommandEvent *event){
            dispatch_async(dispatch_get_main_queue(),^{seekAudio(seconds(player.currentTime)-15);});return MPRemoteCommandHandlerStatusSuccess;
        }];
        [center.changePlaybackPositionCommand addTargetWithHandler:^MPRemoteCommandHandlerStatus(MPRemoteCommandEvent *event){
            if(![event isKindOfClass:[MPChangePlaybackPositionCommandEvent class]])return MPRemoteCommandHandlerStatusCommandFailed;
            double time=((MPChangePlaybackPositionCommandEvent*)event).positionTime;
            dispatch_async(dispatch_get_main_queue(),^{seekAudio(time);});return MPRemoteCommandHandlerStatusSuccess;
        }];
    });
    center.playCommand.enabled=YES;center.pauseCommand.enabled=YES;center.togglePlayPauseCommand.enabled=YES;center.changePlaybackPositionCommand.enabled=YES;center.skipForwardCommand.preferredIntervals=@[@15];center.skipBackwardCommand.preferredIntervals=@[@15];center.skipForwardCommand.enabled=YES;center.skipBackwardCommand.enabled=YES;
}
bool teledrive_audio_command(const char *tokenUTF8,const char *actionUTF8,const char *urlUTF8,const char *titleUTF8,double value,TDStatus *out) {
    @autoreleasepool {
        NSString *token=[NSString stringWithUTF8String:tokenUTF8];
        NSString *action=[NSString stringWithUTF8String:actionUTF8];
        NSString *url=[NSString stringWithUTF8String:urlUTF8];
        NSString *title=[NSString stringWithUTF8String:titleUTF8];
        __block BOOL ok=YES;
        void (^execute)(void)=^{
            if([action isEqualToString:@"start"]){
                NSURL *address=[NSURL URLWithString:url];
                if(![address.scheme isEqualToString:@"http"]||![address.host isEqualToString:@"127.0.0.1"]||![address.path isEqualToString:[@"/media/" stringByAppendingString:token]]){ok=NO;return;}
                stopAudio();
                NSError *error=nil;
                AVAudioSession *session=[AVAudioSession sharedInstance];
                if(![session setCategory:AVAudioSessionCategoryPlayback mode:AVAudioSessionModeDefault options:0 error:&error]||![session setActive:YES error:&error]){ok=NO;return;}
                currentToken=[token copy];trackTitle=[title copy];desiredRate=1;
                AVPlayerItem *item=[AVPlayerItem playerItemWithURL:address];
                item.preferredForwardBufferDuration=30;
                AVPlayer *startedPlayer=[AVPlayer playerWithPlayerItem:item];
                player=startedPlayer;player.volume=desiredVolume;
                __weak AVPlayer *observedPlayer=startedPlayer;
                player.automaticallyWaitsToMinimizeStalling=YES;
                installCommands();
                timeObserver=[player addPeriodicTimeObserverForInterval:CMTimeMake(1,1) queue:dispatch_get_main_queue() usingBlock:^(CMTime time){if(player&&player==observedPlayer)publish();}];
                endObserver=[[NSNotificationCenter defaultCenter] addObserverForName:AVPlayerItemDidPlayToEndTimeNotification object:item queue:[NSOperationQueue mainQueue] usingBlock:^(NSNotification *n){if(player==startedPlayer)pauseAudio();}];
                routeObserver=[[NSNotificationCenter defaultCenter] addObserverForName:AVAudioSessionRouteChangeNotification object:session queue:[NSOperationQueue mainQueue] usingBlock:^(NSNotification *n){
                    if(player==startedPlayer&&[n.userInfo[AVAudioSessionRouteChangeReasonKey] unsignedIntegerValue]==AVAudioSessionRouteChangeReasonOldDeviceUnavailable)pauseAudio();
                }];
                interruptionObserver=[[NSNotificationCenter defaultCenter] addObserverForName:AVAudioSessionInterruptionNotification object:session queue:[NSOperationQueue mainQueue] usingBlock:^(NSNotification *n){
                    if(player==startedPlayer&&[n.userInfo[AVAudioSessionInterruptionTypeKey] unsignedIntegerValue]==AVAudioSessionInterruptionTypeBegan)pauseAudio();
                }];
                if(!resumeAudio()){stopAudio();ok=NO;return;}
            }else if(!player||![currentToken isEqualToString:token]){
                if(![action isEqualToString:@"stop"])ok=NO;
                return;
            }else if([action isEqualToString:@"stop"]){stopAudio();return;}
            else if([action isEqualToString:@"toggle"]){if(wantsPlay)pauseAudio();else ok=resumeAudio();}
            else if([action isEqualToString:@"seek"])seekAudio(value);
            else if([action isEqualToString:@"rate"]){if(isfinite(value)&&value>=0.5&&value<=2.0){desiredRate=(float)value;if(wantsPlay)[player playImmediatelyAtRate:desiredRate];publish();}else ok=NO;}
            else if([action isEqualToString:@"volume"]){if(isfinite(value)&&value>=0&&value<=1){desiredVolume=(float)value;player.volume=desiredVolume;}else ok=NO;}
            else if(![action isEqualToString:@"status"]){ok=NO;return;}
            if(out&&player){
                out->time=seconds(player.currentTime);out->duration=seconds(player.currentItem.duration);
                out->rate=desiredRate;out->volume=player.volume;out->playing=wantsPlay;
                out->loading=player.currentItem.status==AVPlayerItemStatusUnknown||player.timeControlStatus==AVPlayerTimeControlStatusWaitingToPlayAtSpecifiedRate;
                out->error=player.status==AVPlayerStatusFailed||player.currentItem.status==AVPlayerItemStatusFailed;
                if(out->error){wantsPlay=NO;out->playing=false;out->loading=false;}
            }
        };
        if([NSThread isMainThread])execute();else dispatch_sync(dispatch_get_main_queue(),execute);
        return ok;
    }
}
