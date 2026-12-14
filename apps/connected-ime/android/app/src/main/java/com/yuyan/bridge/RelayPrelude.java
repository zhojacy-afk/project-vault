package com.yuyan.bridge;

import java.io.ByteArrayOutputStream;
import java.io.EOFException;
import java.io.IOException;
import java.io.InputStream;
import java.nio.ByteBuffer;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;

/** Reads exactly one relay prelude frame, without prefetching any following inner TLS bytes. */
final class RelayPrelude {
    private RelayPrelude() { }

    static String readLine(InputStream input) throws IOException {
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        while (true) {
            int value = input.read();
            if (value < 0) throw new EOFException("Relay closed before prelude completed");
            if (value == '\n') break;
            if (bytes.size() >= 4096) throw new IOException("Relay prelude exceeds limit");
            bytes.write(value);
        }
        String line = StandardCharsets.UTF_8.newDecoder().onMalformedInput(CodingErrorAction.REPORT)
                .onUnmappableCharacter(CodingErrorAction.REPORT)
                .decode(ByteBuffer.wrap(bytes.toByteArray())).toString();
        if (line.isEmpty() || line.charAt(0) == '\uFEFF') throw new IOException("Invalid relay prelude");
        return line;
    }
}
