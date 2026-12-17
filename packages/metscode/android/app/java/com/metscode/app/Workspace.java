package com.metscode.app;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.Arrays;
import java.util.concurrent.TimeUnit;

/**
 * The agent's folder. Every path is resolved inside it; "..", absolute paths and symlinks that
 * lead outside are refused, so the agent can't read or change the rest of the phone.
 */
public final class Workspace {
    public static final int MAX_READ = 400000;
    public static final int MAX_OUTPUT = 200000;

    private final File root;
    private final String shell;

    public Workspace(File root, String shell) {
        this.root = root;
        this.shell = shell;
        root.mkdirs();
    }

    public File root() {
        return root;
    }

    /** The file a workspace path names, as its canonical (real) path, or an error if that is outside. */
    public File resolve(String path) throws IOException {
        if (path == null || path.length() == 0) path = ".";
        String base = root.getCanonicalPath();
        File f = new File(new File(root, path).getCanonicalPath());
        String full = f.getPath();
        if (!full.equals(base) && !full.startsWith(base + File.separator)) throw new IOException("That path is outside the workspace: " + path);
        return f;
    }

    private boolean isRoot(File f) throws IOException {
        return f.getPath().equals(root.getCanonicalPath());
    }

    public String list(String path) throws IOException {
        File d = resolve(path);
        if (!d.exists()) throw new IOException("No such folder: " + path);
        if (!d.isDirectory()) return path;
        StringBuilder sb = new StringBuilder();
        listInto(d, "", sb, 0);
        return sb.length() == 0 ? "(empty)" : sb.toString();
    }

    private void listInto(File d, String prefix, StringBuilder sb, int depth) {
        File[] kids = d.listFiles();
        if (kids == null) return;
        Arrays.sort(kids);
        for (File k : kids) {
            if (sb.length() > 20000) return;
            if (k.isDirectory()) {
                sb.append(prefix).append(k.getName()).append("/\n");
                if (depth < 3 && !k.getName().equals(".git") && !k.getName().equals("node_modules")) listInto(k, prefix + k.getName() + "/", sb, depth + 1);
            } else sb.append(prefix).append(k.getName()).append("  ").append(k.length()).append(" B\n");
        }
    }

    public String read(String path) throws IOException {
        File f = resolve(path);
        if (!f.isFile()) throw new IOException("No such file: " + path);
        if (f.length() > MAX_READ) throw new IOException("File is too big to read here (" + f.length() + " bytes)");
        return new String(readAll(new FileInputStream(f), MAX_READ), "UTF-8");
    }

    public void write(String path, String content) throws IOException {
        File f = resolve(path);
        if (isRoot(f) || f.isDirectory()) throw new IOException("That path is a folder: " + path);
        File parent = f.getParentFile();
        if (parent != null) parent.mkdirs();
        FileOutputStream out = new FileOutputStream(f);
        try {
            out.write(content.getBytes("UTF-8"));
        } finally {
            out.close();
        }
    }

    public boolean delete(String path) throws IOException {
        File f = resolve(path);
        if (isRoot(f)) throw new IOException("Won't delete the workspace itself");
        return deleteTree(f);
    }

    /** Deletes a folder's contents without following symlinks out of it. */
    private static boolean deleteTree(File f) throws IOException {
        boolean link = java.nio.file.Files.isSymbolicLink(f.toPath());
        File[] kids = link ? null : f.listFiles();
        if (kids != null) for (File k : kids) deleteTree(k);
        return f.delete();
    }

    public static final class Result {
        public final int code;
        public final String out;

        Result(int code, String out) {
            this.code = code;
            this.out = out;
        }
    }

    /** Run a command with the workspace as its folder; stops it after timeoutMs. */
    public Result run(String command, long timeoutMs) throws IOException, InterruptedException {
        ProcessBuilder pb = new ProcessBuilder(shell, "-c", command);
        pb.directory(root);
        pb.redirectErrorStream(true);
        pb.environment().put("HOME", root.getAbsolutePath());
        pb.environment().put("PWD", root.getAbsolutePath());
        final Process p = pb.start();
        p.getOutputStream().close();
        final ByteArrayOutputStream buf = new ByteArrayOutputStream();
        Thread reader = new Thread(new Runnable() {
            public void run() {
                try {
                    InputStream in = p.getInputStream();
                    byte[] b = new byte[8192];
                    int n;
                    while ((n = in.read(b)) > 0) {
                        synchronized (buf) {
                            if (buf.size() < MAX_OUTPUT) buf.write(b, 0, Math.min(n, MAX_OUTPUT - buf.size()));
                        }
                    }
                } catch (IOException ignored) {
                }
            }
        });
        reader.start();
        boolean done = p.waitFor(timeoutMs, TimeUnit.MILLISECONDS);
        if (!done) p.destroyForcibly();
        reader.join(2000);
        String out;
        synchronized (buf) {
            out = buf.toString("UTF-8");
        }
        if (!done) return new Result(124, out + "\n[stopped after " + (timeoutMs / 1000) + " s]");
        return new Result(p.exitValue(), out);
    }

    static byte[] readAll(InputStream in, int max) throws IOException {
        try {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] b = new byte[8192];
            int n;
            while ((n = in.read(b)) > 0 && out.size() <= max) out.write(b, 0, n);
            return out.toByteArray();
        } finally {
            in.close();
        }
    }
}
