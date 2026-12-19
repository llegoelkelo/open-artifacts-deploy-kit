// deployment.yaml settings to the application's environment variables (the names and meanings of
// packages/host/README.md, "Settings", upstream). A setting left out is not set, so the upstream default applies.
import type { DeploymentConfig } from './config.ts';
import type { Origins } from './origins.ts';

export function applicationVars(settings: DeploymentConfig['settings'], origins: Origins): Record<string, string> {
  const vars: Record<string, string> = {
    OA_APP_ORIGIN: origins.app,
    OA_CONTENT_ORIGIN: origins.content,
    OA_PUBLIC_ACCESS: String(settings.publicAccess),
  };
  if (settings.ownerName !== undefined) vars.OA_OWNER_NAME = settings.ownerName;
  if (settings.owners !== undefined && settings.owners.length > 0) vars.OA_OWNERS = settings.owners.join(',');
  if (settings.signup !== undefined) vars.OA_SIGNUP = settings.signup;
  if (settings.linkMaxRole !== undefined) vars.OA_LINK_MAX_ROLE = settings.linkMaxRole;
  if (settings.trashDays !== undefined) vars.OA_TRASH_DAYS = String(settings.trashDays);
  if (settings.siteName !== undefined) vars.OA_SITE_NAME = settings.siteName;
  if (settings.siteIcon !== undefined) vars.OA_SITE_ICON = settings.siteIcon;
  return vars;
}
