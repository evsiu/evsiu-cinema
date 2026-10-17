# The JavaScript bridge: R8 must keep every @JavascriptInterface method under its own name.
-keepclassmembers class com.evsiu.cinema.tv.NativeBridge {
    @android.webkit.JavascriptInterface <methods>;
}
-keepattributes JavascriptInterface
# Media3 ships its own consumer rules.
