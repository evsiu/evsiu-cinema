# The JavaScript bridge: R8 must keep every @JavascriptInterface method under its own name.
-keepclassmembers class com.evsiu.cinema.tv.NativeBridge {
    @android.webkit.JavascriptInterface <methods>;
}
-keepattributes JavascriptInterface
# Media3 ships its own consumer rules.
# Made by name from res/drawable (<drawable class="...">): resource shrinking does not see those names.
-keep class com.evsiu.cinema.tv.GlassDrawable { <init>(); }
