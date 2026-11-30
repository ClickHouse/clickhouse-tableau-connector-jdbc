(function propertiesbuilder(attr) {
    var props = {};

    // setting custom Connection Parameters
    if(attr["v-custom-connection-params"] && attr["v-custom-connection-params"].length > 0){
        var customParams = attr["v-custom-connection-params"].split(',');
        for(var i = 0; i < customParams.length; i++){
            var param = customParams[i].split('=');
            props[param[0]] = param[1];
        }
    }

    var auth = attr["authentication"];
    if (auth == "auth-pass" || auth == "oauth") {
        // JWT, sent as "Authorization: Bearer <token>". auth-pass: the token is entered in the
        // (secure) password field. oauth: Tableau gets it from the IdP (Okta etc.) and refreshes
        // it; ACCESSTOKEN holds the current access token. The driver accepts only one auth
        // method, so drop every other credential, including ones passed via Custom Connection
        // Parameters.
        var raw = auth == "oauth" ? attr["ACCESSTOKEN"] : attr["password"];
        var token = (raw || "").replace(/^\s*Bearer\s+/i, "").replace(/\s+/g, "");
        for (var key in props) {
            if (props.hasOwnProperty(key) && /^(user|password|access_token|ssl_authentication|http_header_authorization)$/i.test(key)) {
                delete props[key];
            }
        }
        props["bearer_token"] = token;
    } else {
        props["user"] = attr["username"];
        props["password"] = attr["password"];
    }

    if (attr["sslmode"] == "require") {
        props["ssl"] = "true";
    }

    return props;
})
