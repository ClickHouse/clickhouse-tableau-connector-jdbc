(function propertiesbuilder(attr) {
    // Same parsing rules as connectionBuilder.js: split on the first '=',
    // skip pairs with an empty key or value
    function parseKeyValueList(str) {
        var pairs = [];
        if (!str || str.length === 0) {
            return pairs;
        }
        var items = str.split(',');
        for (var i = 0; i < items.length; i++) {
            var eq = items[i].indexOf('=');
            if (eq < 0) {
                continue;
            }
            var key = items[i].substring(0, eq).replace(/^\s+|\s+$/g, '');
            var value = items[i].substring(eq + 1).replace(/^\s+|\s+$/g, '');
            if (key.length === 0 || value.length === 0) {
                continue;
            }
            pairs.push([key, value]);
        }
        return pairs;
    }

    var props = {};

    // jdbc-v2 (0.9.7+) rejects unknown config keys with
    // ClientMisconfigurationException; with this flag the driver only logs
    // a WARN. Users can override it back to 'false' in the field below.
    props['ignore_unknown_config_key'] = 'true';

    // The database picked in the Tableau UI becomes the connection default
    // database, so unqualified tables in Custom SQL resolve there. jdbc-v2
    // sends an explicit database with every request, which overrides any
    // "USE db" from Initial SQL — mapping the schema here replaces that
    // old V1 pattern. An explicit database=... below still wins.
    if (attr['schema'] && attr['schema'].length > 0) {
        props['database'] = attr['schema'];
    }

    // true when the user passes type mappings themselves, under the driver's current or
    // deprecated property name
    function hasTypeMappings(pairs) {
        for (var i = 0; i < pairs.length; i++) {
            if (pairs[i][0] == 'jdbc_type_mappings' || pairs[i][0] == 'typeMappings') {
                return true;
            }
        }
        return false;
    }

    var customProps = parseKeyValueList(attr['v-custom-connection-params']);

    // UInt64 and the 128/256-bit integers do not fit Tableau's 64-bit integer, so the driver is
    // asked to return them as strings, as the V1 connector did with typeMappings. The type
    // mappings field adds to these defaults or overrides them, e.g. UInt64=java.math.BigInteger
    // makes UInt64 a number again. jdbc-v2 has jdbc_type_mappings since 0.10.0; 0.9.x skips it
    // only because of ignore_unknown_config_key above.
    // Mappings passed explicitly in the driver properties or URL parameters fields replace all
    // of this: the driver refuses a connection that carries both jdbc_type_mappings and
    // typeMappings, and a URL parameter overrides the property anyway.
    if (!hasTypeMappings(customProps) && !hasTypeMappings(parseKeyValueList(attr['v-custom-url-params']))) {
        var typeMappings = {
            'UInt64': 'java.lang.String',
            'Int128': 'java.lang.String',
            'UInt128': 'java.lang.String',
            'Int256': 'java.lang.String',
            'UInt256': 'java.lang.String'
        };
        var customTypeMappings = parseKeyValueList(attr['v-custom-type-mappings']);
        for (var m = 0; m < customTypeMappings.length; m++) {
            typeMappings[customTypeMappings[m][0]] = customTypeMappings[m][1];
        }
        var typeMappingsArr = [];
        for (var typeName in typeMappings) {
            typeMappingsArr.push(typeName + '=' + typeMappings[typeName]);
        }
        props['jdbc_type_mappings'] = typeMappingsArr.join(',');
    }

    for (var i = 0; i < customProps.length; i++) {
        props[customProps[i][0]] = customProps[i][1];
    }

    var auth = attr["authentication"];
    if (auth == "oauth") {
        // Sign in with SSO: Tableau gets a JWT access token from the identity provider (Okta etc.)
        // and refreshes it; ACCESSTOKEN holds the current one. It is sent as
        // "Authorization: Bearer <token>". The driver accepts only one auth method, so drop every
        // other credential, including ones passed via Custom Connection Parameters.
        var token = (attr["ACCESSTOKEN"] || "").replace(/^\s*Bearer\s+/i, "").replace(/\s+/g, "");
        for (var key in props) {
            if (props.hasOwnProperty(key) && /^(user|password|access_token|ssl_authentication|http_header_authorization)$/i.test(key)) {
                delete props[key];
            }
        }
        props["bearer_token"] = token;
    } else {
        // Never hand the driver an undefined value: the Password field is optional, and a
        // missing username falls back to the ClickHouse default user.
        props["user"] = attr["username"] ? attr["username"] : "default";
        props["password"] = attr["password"] ? attr["password"] : "";
    }

    if (attr["sslmode"] == "require") {
        props["ssl"] = "true";
    }

    return props;
})
