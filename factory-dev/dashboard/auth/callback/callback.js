// The App's callback URL (.../auth/callback) lands here; pass the query (code, state) on to the dashboard's main page.
// Nothing is read or sent from here.
location.replace(location.pathname.replace(/auth\/callback\/?(index\.html)?$/, '') + location.search);
