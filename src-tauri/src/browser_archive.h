#import <Foundation/Foundation.h>
// Strict local archive reader; returns nil on any malformed or unsupported entry.
// CRX signature is not verified. Packages remain untrusted.
NSDictionary<NSString *,NSData *> *TDUnpackBrowserArchive(NSData *archive);
