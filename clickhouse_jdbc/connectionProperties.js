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

    if (attr["authentication"] == "auth-pass") {
        // JWT: the token is entered in the (secure) password field and sent as
        // "Authorization: Bearer <token>". The driver accepts only one auth method,
        // so user/password must not be set alongside it.
        var token = (attr["password"] || "").replace(/^\s*Bearer\s+/i, "").replace(/\s+/g, "");
        delete props["user"];
        delete props["password"];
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
