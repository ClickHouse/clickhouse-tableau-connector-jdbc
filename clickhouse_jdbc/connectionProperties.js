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
        props["user"] = attr["username"];
        props["password"] = attr["password"];
    }

    if (attr["sslmode"] == "require") {
        props["ssl"] = "true";
    }

    return props;
})
