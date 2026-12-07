$ErrorActionPreference = 'Stop'
try {
    $directories = [Console]::In.ReadToEnd() | ConvertFrom-Json
    $identity = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
    $trusted = @($identity.Value, 'S-1-5-18', 'S-1-5-32-544')
    foreach ($directory in $directories) {
        $acl = Get-Acl -LiteralPath $directory.path
        if ($acl.GetOwner([System.Security.Principal.SecurityIdentifier]).Value -ne $identity.Value) {
            throw 'Unexpected profile owner'
        }
        if ($directory.created) {
            $acl = New-Object System.Security.AccessControl.DirectorySecurity
            $acl.SetOwner($identity)
            $acl.SetAccessRuleProtection($true, $false)
            $rule = New-Object System.Security.AccessControl.FileSystemAccessRule(
                $identity, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow'
            )
            $acl.AddAccessRule($rule)
            Set-Acl -LiteralPath $directory.path -AclObject $acl
        }
        $acl = Get-Acl -LiteralPath $directory.path
        foreach ($rule in $acl.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier])) {
            if ($rule.AccessControlType -eq 'Allow' -and $rule.IdentityReference.Value -notin $trusted -and
                $rule.FileSystemRights -ne 0) {
                throw 'Profile grants access to another identity'
            }
        }
    }
} catch {
    [Console]::Error.WriteLine('Windows profile ACL validation failed')
    exit 1
}
