Pod::Spec.new do |s|
  s.name = 'FotosTimeline'
  s.version = '0.1.0'
  s.summary = 'Native direct-touch gallery timeline for Fotos.'
  s.description = s.summary
  s.license = { :type => 'CC-BY-NC-SA-4.0' }
  s.author = 'Fotos'
  s.homepage = 'https://github.com/juergengeck/fotos'
  s.source = { :git => 'https://github.com/juergengeck/fotos.git' }
  s.platform = :ios, '15.1'
  s.swift_version = '5.9'
  s.static_framework = true
  s.frameworks = 'UIKit'
  s.dependency 'ExpoModulesCore'
  s.source_files = '*.swift'
  s.pod_target_xcconfig = { 'DEFINES_MODULE' => 'YES' }
end
