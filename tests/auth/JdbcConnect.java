// Opens a JDBC connection exactly as Tableau would (URL + properties produced by the connector's
// own JS, passed as JSON on argv[0]) and prints `OK <currentUser()>` or `FAIL <error>`.
// Exit code: 0 = connected, 1 = rejected. Run with the clickhouse-jdbc jar on the classpath:
//   java --class-path clickhouse-jdbc-X-all-dependencies.jar JdbcConnect.java '<json>'
import java.sql.*;
import java.util.*;

public class JdbcConnect {
  public static void main(String[] a) {
    String json = a[0];
    String url = str(json, "url");
    Properties p = new Properties();
    p.putAll(props(json));
    DriverManager.setLoginTimeout(15);
    try (Connection c = DriverManager.getConnection(url, p);
         Statement s = c.createStatement();
         ResultSet rs = s.executeQuery("SELECT currentUser()")) {
      rs.next();
      System.out.println("OK " + rs.getString(1));
    } catch (Throwable e) {
      Throwable r = e;
      while (r.getCause() != null && r.getCause() != r) r = r.getCause();
      System.out.println("FAIL " + firstLine(e.getMessage()) + " | root: " + firstLine(r.getMessage()));
      System.exit(1);
    }
  }

  static String firstLine(String s) { if (s == null) return "null"; int i = s.indexOf('\n'); return i < 0 ? s : s.substring(0, i); }

  // Minimal JSON reading for {"url":"..","props":{"k":"v",..}} with plain string values.
  // Test-only: values must not contain ',', '}' or '"' (true for the generated tokens and passwords).
  static String str(String j, String k) {
    int i = j.indexOf(':', j.indexOf("\"" + k + "\"")) + 1;
    while (j.charAt(i) != '"') i++;
    int e = ++i;
    while (j.charAt(e) != '"' || j.charAt(e - 1) == '\\') e++;
    return j.substring(i, e).replace("\\/", "/").replace("\\\"", "\"");
  }

  static Map<String, String> props(String j) {
    Map<String, String> m = new LinkedHashMap<>();
    int i = j.indexOf('{', j.indexOf("\"props\"")) + 1;
    String body = j.substring(i, j.indexOf('}', i));
    for (String pair : body.split(",")) {
      if (pair.trim().isEmpty()) continue;
      String[] kv = pair.split(":", 2);
      m.put(unq(kv[0]), unq(kv[1]));
    }
    return m;
  }

  static String unq(String s) {
    s = s.trim();
    if (s.startsWith("\"")) s = s.substring(1);
    if (s.endsWith("\"")) s = s.substring(0, s.length() - 1);
    return s;
  }
}
