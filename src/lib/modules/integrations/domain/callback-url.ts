// The one redirect URI this app registers with every vendor. It carries no provider in its path:
// which provider a callback belongs to is read from the stored state, so a code issued for one
// vendor cannot be presented as another's, and adding an integration needs no new route.
//
// HubSpot, Xero, and Google all require the redirect URI to match the registered value byte for
// byte, and to be the same string at the authorize step and the token exchange. This is therefore
// the single place it is built. It lives in the module rather than beside the route because both
// steps need it, and a route may not import another route.

export function callbackUrl(origin: string): string {
	return `${origin}/api/integrations/callback`;
}
