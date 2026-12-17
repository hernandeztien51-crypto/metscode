import com.android.apksig.ApkSigner;
import com.android.apksig.ApkVerifier;

import java.io.File;
import java.io.FileInputStream;
import java.security.KeyStore;
import java.security.PrivateKey;
import java.security.cert.X509Certificate;
import java.util.Collections;

/** Signs the APK (scheme v2) with the Metscode release key; makes the key on first run. */
public class Sign {
    public static void main(String[] a) throws Exception {
        File ks = new File(a[0]);
        String pass = System.getenv().getOrDefault("KEYSTORE_PASS", "metscode");
        if (!ks.exists()) {
            Process p = new ProcessBuilder("keytool", "-genkeypair", "-keystore", ks.getPath(), "-storetype", "PKCS12", "-storepass", pass, "-alias", "metscode",
                    "-keyalg", "RSA", "-keysize", "3072", "-validity", "10000", "-dname", "CN=Metscode, O=Metscode").inheritIO().start();
            if (p.waitFor() != 0) throw new RuntimeException("keytool failed");
            System.out.println("made a new signing key: " + ks);
        }
        KeyStore store = KeyStore.getInstance("PKCS12");
        try (FileInputStream in = new FileInputStream(ks)) {
            store.load(in, pass.toCharArray());
        }
        PrivateKey key = (PrivateKey) store.getKey("metscode", pass.toCharArray());
        X509Certificate cert = (X509Certificate) store.getCertificate("metscode");
        ApkSigner.SignerConfig signer = new ApkSigner.SignerConfig.Builder("METSCODE", key, Collections.singletonList(cert)).build();
        File out = new File(a[2]);
        new ApkSigner.Builder(Collections.singletonList(signer))
                .setInputApk(new File(a[1]))
                .setOutputApk(out)
                .setMinSdkVersion(Integer.parseInt(a[3]))
                .setV1SigningEnabled(false) // v1 (JAR) signing is only needed below Android 7; this app needs 8+
                .setV2SigningEnabled(true)
                .setCreatedBy("Metscode build.py")
                .build()
                .sign();
        ApkVerifier.Result r = new ApkVerifier.Builder(out).build().verify();
        if (!r.isVerified()) throw new RuntimeException("signature check failed: " + r.getErrors());
        String sha = String.format("%064x", new java.math.BigInteger(1, java.security.MessageDigest.getInstance("SHA-256").digest(cert.getEncoded())));
        System.out.println("signed and verified: v1 " + r.isVerifiedUsingV1Scheme() + ", v2 " + r.isVerifiedUsingV2Scheme() + "; certificate SHA-256 " + sha);
    }
}
