Pod::Spec.new do |s|
  s.name = 'FotosRangeServer'
  s.version = '0.1.0'
  s.summary = 'Native loopback range server for Fotos on-demand media streaming.'
  s.description = s.summary
  s.license = { :type => 'CC-BY-NC-SA-4.0' }
  s.author = 'Fotos'
  s.homepage = 'https://github.com/juergengeck/fotos'
  s.source = { :git => 'https://github.com/juergengeck/fotos.git' }
  s.platform = :ios, '16.0'
  s.swift_version = '5.9'
  s.static_framework = true
  s.frameworks = 'Network'
  s.dependency 'ExpoModulesCore'
  s.source_files = '*.swift'
  s.pod_target_xcconfig = { 'DEFINES_MODULE' => 'YES' }
end
