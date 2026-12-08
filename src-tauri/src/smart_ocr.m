#import <Foundation/Foundation.h>
#import <Vision/Vision.h>
#import <ImageIO/ImageIO.h>
#import <CoreGraphics/CoreGraphics.h>
#include <stdlib.h>
#include <string.h>

// No network, temporary file, or persistence of recognized content.
char *teledrive_recognize_image_text(const char *image) {
    @autoreleasepool {
        if (!image) return NULL;
        NSString *encoded = [NSString stringWithUTF8String:image];
        NSData *data = [[NSData alloc] initWithBase64EncodedString:encoded options:0];
        if (!data.length || data.length > 8 * 1024 * 1024) return NULL;
        CGImageSourceRef source = CGImageSourceCreateWithData((__bridge CFDataRef)data, NULL);
        if (!source) return NULL;
        NSDictionary *properties = CFBridgingRelease(CGImageSourceCopyPropertiesAtIndex(source, 0, NULL));
        double width = [properties[(__bridge NSString *)kCGImagePropertyPixelWidth] doubleValue];
        double height = [properties[(__bridge NSString *)kCGImagePropertyPixelHeight] doubleValue];
        if (width <= 0 || height <= 0 || width * height > 40000000) {
            CFRelease(source); return NULL;
        }
        NSDictionary *options = @{
            (__bridge NSString *)kCGImageSourceCreateThumbnailFromImageAlways:@YES,
            (__bridge NSString *)kCGImageSourceCreateThumbnailWithTransform:@YES,
            (__bridge NSString *)kCGImageSourceThumbnailMaxPixelSize:@2500,
            (__bridge NSString *)kCGImageSourceShouldCacheImmediately:@YES
        };
        CGImageRef thumbnail = CGImageSourceCreateThumbnailAtIndex(source, 0, (__bridge CFDictionaryRef)options);
        CFRelease(source);
        if (!thumbnail) return NULL;
        VNRecognizeTextRequest *request = [[VNRecognizeTextRequest alloc] init];
        request.recognitionLevel = VNRequestTextRecognitionLevelAccurate;
        request.usesLanguageCorrection = YES;
        if (@available(iOS 16.0, *)) {
            request.automaticallyDetectsLanguage = YES;
        } else {
            NSArray<NSString *> *supported = [VNRecognizeTextRequest supportedRecognitionLanguagesForTextRecognitionLevel:request.recognitionLevel revision:request.revision error:NULL];
            if ([supported containsObject:@"vi-VN"]) request.recognitionLanguages = @[@"vi-VN", @"en-US"];
        }
        VNImageRequestHandler *handler = [[VNImageRequestHandler alloc] initWithCGImage:thumbnail options:@{}];
        NSError *error = nil;
        BOOL success = [handler performRequests:@[request] error:&error];
        CGImageRelease(thumbnail);
        if (!success || error) return NULL;
        NSMutableString *output = [NSMutableString string];
        for (VNRecognizedTextObservation *observation in request.results) {
            NSString *line = [observation topCandidates:1].firstObject.string;
            if (line.length) [output appendFormat:@"%@\n", line];
            if (output.length >= 100000) break;
        }
        return strdup(output.UTF8String ?: "");
    }
}
void teledrive_free_ocr_text(char *text) { free(text); }
